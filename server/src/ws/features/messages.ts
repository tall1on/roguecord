import type { HandlerMap } from '../registry';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAccess } from '../../access';
import { withMessageEmbeds } from '../../messages/embeds';
import {
  createMessage,
  createMessageAttachment,
  deleteMessageById,
  getChannelById,
  getChannelMessages,
  getMessageAttachments,
  getMessageById,
  getMessageReactionSummary,
  getUserById,
  getUserServerRoles,
  markChannelReadUpToMessage,
  toggleMessageReaction
} from '../../models';
import { getHighestRolePosition } from '../../permissions';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { buildS3StorageKey, uploadFileToS3 } from '../../storage/s3Storage';
import type { ClientConnection } from '../connectionManager';
import { broadcastToChannel, canInChannel, postingProblem, requireChannelPermission } from '../shared/channelAccess';
import { claimSlowmode } from '../shared/slowmode';
import {
  BLOCKED_FOLDER_UPLOAD_EXTENSIONS,
  buildAttachmentReadUrl,
  deleteStoredMessageAttachment,
  enrichMessageAttachmentsForClient,
  getNormalizedFileExtension,
  MAX_FOLDER_FILE_SIZE_BYTES,
  sanitizeFileName,
  storeFile
} from '../shared/files';
import { getResolvedUser } from '../shared/members';
import { getPermissionContext } from '../shared/permissionContext';
import { getStorageRuntimeConfig } from '../shared/storageConfig';

const MESSAGE_PAGE_SIZE = 25;

const handleGetMessages = async (
  client: ClientConnection,
  payload: { channel_id: string; before_created_at?: string; before_id?: string; limit?: number }
) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  if (!channel_id) return;

  const beforeCreatedAt = typeof payload.before_created_at === 'string' ? payload.before_created_at : undefined;
  const beforeId = typeof payload.before_id === 'string' ? payload.before_id : undefined;

  const before = beforeCreatedAt && beforeId
    ? {
        createdAt: beforeCreatedAt,
        id: beforeId
      }
    : undefined;
  const isOlderPageRequest = Boolean(before);

  const access = await getAccess();
  const readable = access.can(client.userId, channel_id, 'read_message_history');
  const page = readable ? await getChannelMessages(channel_id, MESSAGE_PAGE_SIZE, before) : { messages: [], hasMore: false };
  const messagesWithAttachments = await enrichMessageAttachmentsForClient(page.messages);
  const oldestMessage = page.messages[0];

  client.ws.send(JSON.stringify({
    type: 'messages_list',
    payload: {
      channel_id,
      messages: messagesWithAttachments,
      has_more: page.hasMore,
      history_hidden: !readable,
      page_size: MESSAGE_PAGE_SIZE,
      is_older_page: isOlderPageRequest,
      request_before_created_at: beforeCreatedAt || null,
      request_before_id: beforeId || null,
      before_created_at: oldestMessage?.created_at || null,
      before_id: oldestMessage?.id || null
    }
  }));
};

const handleSendMessage = async (client: ClientConnection, payload: { channel_id: string, content: string, reply_to_message_id?: string | null, attachments?: Array<{ file_name?: string; mime_type?: string; data_base64?: string }> }) => {
  if (!client.userId) return;
  const { channel_id, content } = payload;
  const replyToMessageId = typeof payload.reply_to_message_id === 'string' && payload.reply_to_message_id.trim()
    ? payload.reply_to_message_id.trim()
    : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (!channel_id || (!content && attachments.length === 0)) return;

  const channel = await getChannelById(channel_id);
  const problem = channel ? await postingProblem(client.userId, channel, attachments.length > 0) : 'Channel not found';
  if (problem) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: problem } }));
    return;
  }

  const user = await getResolvedUser(client.userId);
  if (!user) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  let replyToMessage = null;
  if (replyToMessageId) {
    replyToMessage = await getMessageById(replyToMessageId);
    if (!replyToMessage || replyToMessage.channel_id !== channel_id || !(await canInChannel(client.userId, channel_id, 'read_message_history'))) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Reply target not found' } }));
      return;
    }
  }

  const tooSoon = await claimSlowmode(client.userId, channel_id);
  if (tooSoon) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: tooSoon } }));
    return;
  }

  const message = await createMessage(channel_id, client.userId, content || '', replyToMessageId);

  const createdAttachments: Array<Record<string, unknown>> = [];

  for (const attachment of attachments) {
    const originalName = sanitizeFileName(typeof attachment?.file_name === 'string' ? attachment.file_name : 'attachment');
    const mimeType = typeof attachment?.mime_type === 'string' && attachment.mime_type.trim() ? attachment.mime_type.trim() : null;
    if (typeof attachment?.data_base64 !== 'string') {
      continue;
    }
    const dataBase64 = attachment.data_base64;

    let fileBuffer: Buffer;
    try {
      fileBuffer = Buffer.from(dataBase64, 'base64');
    } catch {
      continue;
    }
    const normalizedBase64 = dataBase64.replace(/\s+/g, '');
    const canonicalBase64 = fileBuffer.toString('base64');
    const isValidBase64 = normalizedBase64 === canonicalBase64
      || normalizedBase64 === canonicalBase64.replace(/=+$/, '');
    if (!isValidBase64 || fileBuffer.length > MAX_FOLDER_FILE_SIZE_BYTES) {
      continue;
    }

    const extension = getNormalizedFileExtension(originalName);
    if (extension && BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension)) {
      continue;
    }

    const ext = path.extname(originalName).slice(0, 20);
    const storageName = `${crypto.randomUUID()}${ext}`;
    const storageRuntime = await getStorageRuntimeConfig();
    let storageProvider: 'data_dir' | 's3' = 'data_dir';
    let storageKey: string | null = null;

    if (storageRuntime.storageType === 's3' && storageRuntime.s3Config) {
      storageProvider = 's3';
      storageKey = buildS3StorageKey(storageRuntime.s3Config.prefix, channel_id, storageName);
      await uploadFileToS3({
        config: storageRuntime.s3Config,
        key: storageKey,
        buffer: fileBuffer,
        mimeType
      });
    } else {
      const filePath = resolveSafeStoredFilePath(channel_id, storageName);
      ensureChannelFilesDir(channel_id);
      fs.writeFileSync(filePath, fileBuffer);
    }

    const createdAttachment = await createMessageAttachment({
      messageId: message.id,
      originalName,
      storageName,
      storageProvider,
      storageKey,
      mimeType,
      sizeBytes: fileBuffer.length
    });

    createdAttachments.push({
      ...createdAttachment,
      url: await buildAttachmentReadUrl({
        storageProvider,
        channelId: channel_id,
        storageName,
        storageKey,
        originalName,
        mimeType,
        persistedS3Config: storageRuntime.storageType === 's3' ? storageRuntime.s3Config : null
      })
    });
  }

  await markChannelReadUpToMessage({
    userId: client.userId,
    channelId: channel_id,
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
  }, (await getAccess()).embedsLinksOf(user, channel_id));

  await broadcastToChannel(channel_id, {
    type: 'new_message',
    payload: { message: messageWithUser }
  });
};

// Emoji only: other clients render this text.
const isReactionEmoji = (value: string) => value.length <= 64
  && /^[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u.test(value)
  && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(value);

const handleToggleMessageReaction = async (
  client: ClientConnection,
  payload: { channel_id?: string; message_id?: string; emoji?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.message_id === 'string' ? payload.message_id : '';
  const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : '';
  if (!channelId || !messageId || !isReactionEmoji(emoji)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid reaction payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message channel not found' } }));
    return;
  }

  const message = await getMessageById(messageId);
  if (!message || message.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message not found' } }));
    return;
  }

  // Taking back an own reaction is always possible.
  const { userId } = client;
  const isOwn = (await getMessageReactionSummary(messageId)).some((reaction) => reaction.emoji === emoji && reaction.user_ids.includes(userId));
  if (!(await requireChannelPermission(client, channelId, isOwn ? 'view_channel' : 'add_reactions', 'You cannot add reactions in this channel', 'Message channel not found'))) return;

  await toggleMessageReaction(messageId, userId, emoji);
  const reactions = await getMessageReactionSummary(messageId);

  await broadcastToChannel(channelId, {
    type: 'message_reactions_updated',
    payload: {
      channel_id: channelId,
      message_id: messageId,
      reactions
    }
  });

  client.ws.send(JSON.stringify({
    type: 'message_reaction_toggled',
    payload: {
      channel_id: channelId,
      message_id: messageId,
      reactions
    }
  }));
};

const handleDeleteMessage = async (
  client: ClientConnection,
  payload: { channel_id?: string; message_id?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.message_id === 'string' ? payload.message_id : '';
  if (!channelId || !messageId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid delete payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message channel not found' } }));
    return;
  }

  const message = await getMessageById(messageId);
  if (!message || message.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message not found' } }));
    return;
  }

  const isAuthor = message.user_id === client.userId;
  if (!(await requireChannelPermission(client, channelId, isAuthor ? 'view_channel' : 'manage_messages', 'Insufficient permissions to delete message', 'Message channel not found'))) return;
  if (!isAuthor) {
    const permissionContext = await getPermissionContext(client.userId);
    if (!permissionContext) return;

    const messageAuthor = await getUserById(message.user_id);
    const messageAuthorRoles = messageAuthor
      ? await getUserServerRoles(permissionContext.serverId, messageAuthor.id, messageAuthor.role)
      : [];

    if (messageAuthor && getHighestRolePosition(messageAuthorRoles) >= getHighestRolePosition(permissionContext.roles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only delete messages from members below your highest role' } }));
      return;
    }
  }

  const attachmentMap = await getMessageAttachments([message.id]);
  const attachments = attachmentMap[message.id] || [];

  try {
    for (const attachment of attachments) {
      await deleteStoredMessageAttachment(channelId, attachment);
    }
  } catch (error) {
    console.error('Failed to delete stored message attachment:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete message attachment' } }));
    return;
  }

  try {
    await deleteMessageById(message.id);
  } catch (error) {
    console.error('Failed to delete message metadata:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete message' } }));
    return;
  }

  await broadcastToChannel(channelId, {
    type: 'message_deleted',
    payload: {
      channel_id: channelId,
      message_id: message.id
    }
  });

  client.ws.send(JSON.stringify({
    type: 'message_delete_success',
    payload: {
      channel_id: channelId,
      message_id: message.id
    }
  }));
};

/** Message types this module answers. */
export const messageHandlers: HandlerMap = {
  get_messages: handleGetMessages,
  send_message: (client, payload) => Array.isArray(payload?.attachments) && payload.attachments.length > 0
    ? storeFile(client, () => handleSendMessage(client, payload))
    : handleSendMessage(client, payload),
  delete_message: handleDeleteMessage,
  toggle_message_reaction: handleToggleMessageReaction
};
