import { createMessage, createMessageAttachment, markChannelReadUpToMessage, type Message } from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { abortPendingUpload, finalizePendingUpload, getPendingUpload, type PendingUploadRecord } from '../../uploads';
import { deleteStoredFiles } from './files';
import { getStorageRuntimeConfig } from './storageConfig';

const MAX_MESSAGE_ATTACHMENTS = 50;

export type StoredUpload = Awaited<ReturnType<typeof finalizePendingUpload>>;

/** The finished uploads of a member with these ids, all for the same channel, or what is wrong with them. */
export function findUploads(userId: string, uploadIds: readonly string[]): PendingUploadRecord[] | string {
  if (!uploadIds[0] || uploadIds.length > MAX_MESSAGE_ATTACHMENTS) return 'Upload ID is required';
  const uploads = uploadIds.flatMap((id) => getPendingUpload(id) ?? []);
  if (uploads.length !== uploadIds.length || uploads.some((upload) => upload.userId !== userId
    || upload.channelId !== uploads[0]!.channelId || (uploads.length > 1 && upload.kind !== 'message_attachment'))) return 'Upload session not found';
  return uploads.some((upload) => upload.receivedBytes !== upload.expectedSize) ? 'Upload is incomplete' : uploads;
}

/** Moves finished uploads into the storage, one after another into `stored`, so that they can be discarded when something fails. */
export async function storeUploads(uploads: readonly PendingUploadRecord[], stored: StoredUpload[]): Promise<void> {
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
}

/** For uploads that did not become part of a message. */
export async function discardUploads(uploads: readonly PendingUploadRecord[], stored: readonly StoredUpload[]): Promise<void> {
  // Nothing refers to these files, so nobody could ever see or delete them.
  await deleteStoredFiles(stored.map((upload) => ({
    channel_id: upload.channelId, storage_provider: upload.storageProvider, storage_key: upload.storageKey, storage_name: upload.storageName
  })));
  for (const upload of uploads) abortPendingUpload(upload.uploadId);
}

/** Saves a message with its files. Everything that could forbid it has to be checked before, and it still has to be published. */
export async function saveMessage(input: {
  userId: string; channelId: string; content: string; replyTo?: string | null; files: readonly StoredUpload[];
  /** From here on the files belong to the message. */
  onCreated?: () => void;
}): Promise<Message> {
  const message = await createMessage(input.channelId, input.userId, input.content, input.replyTo ?? null);
  input.onCreated?.();
  for (const upload of input.files) {
    await createMessageAttachment({
      messageId: message.id,
      originalName: upload.originalName,
      storageName: upload.storageName,
      storageProvider: upload.storageProvider,
      storageKey: upload.storageKey,
      mimeType: upload.mimeType,
      sizeBytes: upload.expectedSize
    });
  }
  await markChannelReadUpToMessage({
    userId: input.userId, channelId: input.channelId, messageId: message.id, messageCreatedAt: message.created_at
  });
  return message;
}
