import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { withMessageEmbeds } from '../../messages/embeds';
import {
  createFolderChannelFile,
  createMessage,
  getChannelById,
  getMessageAttachments,
  getMessageById,
  getUserById,
  markChannelReadUpToMessage
} from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import {
  abortPendingUpload,
  appendPendingUploadChunk,
  createPendingUpload,
  finalizePendingUpload,
  getPendingUpload,
  MAX_UPLOAD_CHUNK_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  sanitizeUploadFileName
} from '../../uploads';
import type { ClientConnection } from '../connectionManager';
import { broadcastToChannel, canInChannel, postingProblem, requireChannelPermission } from '../shared/channelAccess';
import { claimSlowmode } from '../shared/slowmode';
import {
  BLOCKED_FOLDER_UPLOAD_EXTENSIONS,
  createMessageAttachmentRecord,
  deleteStoredFiles,
  getNormalizedFileExtension,
  storeFile
} from '../shared/files';
import { getResolvedUser } from '../shared/members';
import { messageTextProblem } from '../shared/messageTargets';
import { getStorageRuntimeConfig } from '../shared/storageConfig';

const handleBeginFileUpload = async (
  client: ClientConnection,
  payload: { kind?: 'message_attachment' | 'folder_file'; channel_id?: string; file_name?: string; mime_type?: string; size_bytes?: number }
) => {
  if (!client.userId) return;

  const kind = payload?.kind === 'folder_file' ? 'folder_file' : 'message_attachment';
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id.trim() : '';
  const originalName = sanitizeUploadFileName(typeof payload?.file_name === 'string' ? payload.file_name : 'attachment');
  const mimeType = typeof payload?.mime_type === 'string' && payload.mime_type.trim() ? payload.mime_type.trim() : null;
  const expectedSize = typeof payload?.size_bytes === 'number' ? payload.size_bytes : Number(payload?.size_bytes);

  if (!channelId || !Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > MAX_UPLOAD_FILE_SIZE_BYTES) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid upload metadata' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found' } }));
    return;
  }

  if (kind === 'folder_file') {
    if (channel.type !== 'folder') {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
      return;
    }

    if (!(await requireChannelPermission(client, channelId, 'manage_folder_files', 'Insufficient permissions to upload files', 'Folder channel not found'))) {
      return;
    }
  } else {
    const problem = channel.type === 'text' || channel.type === 'rss' ? await postingProblem(client.userId, channel, true) : 'Message channel not found';
    if (problem) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: problem } }));
      return;
    }
  }

  const extension = getNormalizedFileExtension(originalName);
  if (extension && BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension)) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: `Upload blocked: .${extension} files are not allowed.` }
    }));
    return;
  }

  const upload = createPendingUpload({
    kind,
    channelId,
    userId: client.userId,
    originalName,
    mimeType,
    expectedSize
  });

  client.ws.send(JSON.stringify({
    type: 'file_upload_ready',
    payload: {
      upload_id: upload.uploadId,
      channel_id: channelId,
      kind,
      // This server takes upload_ids, confirms with file_upload_completed and names the upload in errors.
      multiple: true,
      chunk_size_bytes: MAX_UPLOAD_CHUNK_SIZE_BYTES,
      max_file_size_bytes: MAX_UPLOAD_FILE_SIZE_BYTES
    }
  }));
};

export const appendUploadChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string },
  ackType: string,
  expectedKind?: 'track_recording'
) => {
  if (!client.userId) return;

  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  const offset = typeof payload?.offset === 'number' ? payload.offset : Number(payload?.offset);
  const dataBase64 = typeof payload?.data_base64 === 'string' ? payload.data_base64 : '';
  // Recording-upload errors carry a machine-readable code and the upload id so the driver's
  // durable queue can tell its own failures apart from unrelated socket errors and decide
  // whether a retry can still succeed.
  const sendError = (message: string, code?: string) => {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: {
        message,
        ...(uploadId ? { upload_id: uploadId } : {}),
        ...(expectedKind && code ? { code } : {})
      }
    }));
  };

  if (!uploadId || !Number.isFinite(offset) || offset < 0 || !dataBase64) {
    sendError('Invalid upload chunk payload', 'invalid_chunk');
    return;
  }

  if (expectedKind) {
    const pending = getPendingUpload(uploadId);
    if (!pending || pending.userId !== client.userId || pending.kind !== expectedKind) {
      // The server may have restarted or the session may have been cleaned up; the client can
      // re-run drive_recording_begin and retry, so this must stay retryable.
      sendError('Upload session not found', 'upload_session_not_found');
      return;
    }
  }

  try {
    const buffer = Buffer.from(dataBase64, 'base64');
    const upload = appendPendingUploadChunk(uploadId, buffer, offset);
    client.ws.send(JSON.stringify({
      type: ackType,
      payload: {
        upload_id: uploadId,
        received_bytes: upload.receivedBytes,
        total_bytes: upload.expectedSize,
        done: upload.receivedBytes === upload.expectedSize
      }
    }));
  } catch (error) {
    sendError(error instanceof Error ? error.message : 'Failed to append upload chunk', 'chunk_failed');
  }
};

const handleUploadFileChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string }
) => appendUploadChunk(client, payload, 'file_upload_chunk_ack');

const MAX_MESSAGE_ATTACHMENTS = 50;

const handleCompleteFileUpload = async (
  client: ClientConnection,
  payload: { upload_id?: string; upload_ids?: string[]; content?: string; reply_to_message_id?: string | null }
) => {
  if (!client.userId) return;

  // Several uploads become the attachments of one message. The first id names the request in replies.
  const uploadIds = [...new Set(Array.isArray(payload?.upload_ids) ? payload.upload_ids : [payload?.upload_id])]
    .map((id) => typeof id === 'string' ? id.trim() : '');
  const uploadId = uploadIds[0] || '';
  const sendError = (message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message, upload_id: uploadId } }));
  if (!uploadId || uploadIds.length > MAX_MESSAGE_ATTACHMENTS) return sendError('Upload ID is required');

  const uploads = uploadIds.flatMap((id) => getPendingUpload(id) ?? []);
  const [pendingUpload] = uploads;
  if (!pendingUpload || uploads.length !== uploadIds.length || uploads.some((upload) => upload.userId !== client.userId
    || upload.channelId !== pendingUpload.channelId || (uploads.length > 1 && upload.kind !== 'message_attachment'))) {
    return sendError('Upload session not found');
  }
  if (uploads.some((upload) => upload.receivedBytes !== upload.expectedSize)) return sendError('Upload is incomplete');

  if (pendingUpload.kind === 'folder_file' && !(await canInChannel(client.userId, pendingUpload.channelId, 'manage_folder_files'))) {
    return sendError('Insufficient permissions to upload files');
  }

  const stored: Awaited<ReturnType<typeof finalizePendingUpload>>[] = [];
  let recorded = false;
  try {
    const storageRuntime = await getStorageRuntimeConfig();
    for (const upload of uploads) {
      stored.push(storageRuntime.storageType === 's3' && storageRuntime.s3Config
        ? await finalizePendingUpload(upload.uploadId, {
            storageType: 's3',
            s3Config: storageRuntime.s3Config,
            s3Prefix: storageRuntime.s3Config.prefix
          })
        : await finalizePendingUpload(upload.uploadId, {
            storageType: 'data_dir',
            localTargetPath: (() => {
              ensureChannelFilesDir(upload.channelId);
              return resolveSafeStoredFilePath(upload.channelId, upload.storageName);
            })()
          }));
    }
    const finalized = stored[0]!;

    if (pendingUpload.kind === 'folder_file') {
      const user = await getUserById(client.userId);
      if (!user) {
        throw new Error('User not found');
      }

      const created = await createFolderChannelFile({
        channelId: pendingUpload.channelId,
        originalName: pendingUpload.originalName,
        storageName: pendingUpload.storageName,
        storageProvider: finalized.storageProvider,
        storageKey: finalized.storageKey,
        mimeType: pendingUpload.mimeType,
        sizeBytes: pendingUpload.expectedSize,
        uploaderUserId: client.userId
      });
      recorded = true;

      await broadcastToChannel(pendingUpload.channelId, {
        type: 'folder_file_uploaded',
        payload: {
          channel_id: pendingUpload.channelId,
          file: {
            ...created,
            uploader_username: user.username
          }
        }
      });

      client.ws.send(JSON.stringify({
        type: 'folder_upload_success',
        payload: { channel_id: pendingUpload.channelId, file_id: created.id }
      }));
      client.ws.send(JSON.stringify({ type: 'file_upload_completed', payload: { upload_id: uploadId } }));
      return;
    }

    const channelId = pendingUpload.channelId;
    const content = typeof payload?.content === 'string' ? payload.content : '';
    const replyToMessageId = typeof payload?.reply_to_message_id === 'string' && payload.reply_to_message_id.trim()
      ? payload.reply_to_message_id.trim()
      : null;

    const channel = await getChannelById(channelId);
    if (!channel) {
      throw new Error('Channel not found');
    }

    const user = await getResolvedUser(client.userId);
    if (!user) {
      throw new Error('User not found');
    }

    const problem = await postingProblem(client.userId, channel, true) ?? messageTextProblem(content, true);
    if (problem) throw new Error(problem);

    let replyToMessage = null;
    if (replyToMessageId) {
      replyToMessage = await getMessageById(replyToMessageId);
      if (!replyToMessage || replyToMessage.channel_id !== channelId || !(await canInChannel(client.userId, channelId, 'read_message_history'))) {
        throw new Error('Reply target not found');
      }
    }

    const tooSoon = await claimSlowmode(client.userId, channelId);
    if (tooSoon) throw new Error(tooSoon);

    const message = await createMessage(channelId, client.userId, content || '', replyToMessageId);
    recorded = true;
    const createdAttachments = [];
    for (const upload of stored) {
      createdAttachments.push(await createMessageAttachmentRecord({
        channelId,
        messageId: message.id,
        originalName: upload.originalName,
        storageName: upload.storageName,
        storageProvider: upload.storageProvider,
        storageKey: upload.storageKey,
        mimeType: upload.mimeType,
        sizeBytes: upload.expectedSize
      }));
    }

    await markChannelReadUpToMessage({
      userId: client.userId,
      channelId,
      messageId: message.id,
      messageCreatedAt: message.created_at
    });

    const replyAttachmentMap = replyToMessage ? await getMessageAttachments([replyToMessage.id]) : {};
    const replyUser = replyToMessage ? await getResolvedUser(replyToMessage.user_id) : null;

    const messageWithUser = await withMessageEmbeds({
      ...message,
      user,
      attachments: createdAttachments,
      reactions: message.reactions || [],
      reply_to_message: replyToMessage && replyUser
        ? {
            ...replyToMessage,
            user: replyUser,
            attachments: replyAttachmentMap[replyToMessage.id] || []
          }
        : null
    }, (await getAccess()).embedsLinksOf(user, channelId));

    await broadcastToChannel(channelId, {
      type: 'new_message',
      payload: { message: messageWithUser }
    });
    client.ws.send(JSON.stringify({ type: 'file_upload_completed', payload: { upload_id: uploadId } }));
  } catch (error) {
    // Nothing refers to these files yet, so nobody could ever see or delete them.
    if (!recorded) await deleteStoredFiles(stored.map((upload) => ({
      channel_id: upload.channelId, storage_provider: upload.storageProvider, storage_key: upload.storageKey, storage_name: upload.storageName
    })));
    for (const upload of uploads) abortPendingUpload(upload.uploadId);
    sendError(error instanceof Error ? error.message : 'Failed to finalize upload');
  }
};

const handleAbortFileUpload = async (client: ClientConnection, payload: { upload_id?: string }) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  if (!uploadId) {
    return;
  }
  if (getPendingUpload(uploadId)?.userId !== client.userId) return;
  abortPendingUpload(uploadId);
  client.ws.send(JSON.stringify({ type: 'file_upload_aborted', payload: { upload_id: uploadId } }));
};

/** Message types this module answers. */
export const uploadHandlers: HandlerMap = {
  begin_file_upload: handleBeginFileUpload,
  upload_file_chunk: handleUploadFileChunk,
  complete_file_upload: (client, payload) => storeFile(client, () => handleCompleteFileUpload(client, payload)),
  abort_file_upload: handleAbortFileUpload
};
