import type { HandlerMap } from '../registry';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import { withMessageEmbeds } from '../../messages/embeds';
import {
  createMessage,
  createMessageAttachment,
  deleteMessageById,
  getChannelById,
  getChannelMessages,
  getChannelMessagesAfter,
  getChannelMessagesAround,
  getMessageAttachments,
  getMessageById,
  getMessageReactionSummary,
  getUserById,
  markChannelReadUpToMessage,
  type MessagePage,
  type MessagePageCursor,
  toggleMessageReaction
} from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { buildS3StorageKey, uploadFileToS3 } from '../../storage/s3Storage';
import type { ClientConnection } from '../connectionManager';
import { broadcastToChannel, canInChannel, postingProblem, requireChannelPermission, sendError } from '../shared/channelAccess';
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
import { isId, messageTextProblem, moderatableAuthors, requireMessage } from '../shared/messageTargets';
import { getStorageRuntimeConfig } from '../shared/storageConfig';

const MESSAGE_PAGE_SIZE = 25;

const readCursor = (createdAt: unknown, id: unknown): MessagePageCursor | undefined =>
  isId(id) && typeof createdAt === 'string' && createdAt.length > 0 && createdAt.length <= 40 ? { createdAt, id } : undefined;

const NO_MESSAGES: MessagePage = { messages: [], hasMore: false, oldest: null, newest: null };

/** The newest messages, those `before` or `after` a message, or `around_id` a message. */
const handleGetMessages = async (
  client: ClientConnection,
  payload: { channel_id: string; before_created_at?: string; before_id?: string; after_created_at?: string; after_id?: string; around_id?: string }
) => {
  if (!client.userId) return;
  const channel_id = payload?.channel_id;
  if (!isId(channel_id)) return;

  const before = readCursor(payload.before_created_at, payload.before_id);
  const after = before ? undefined : readCursor(payload.after_created_at, payload.after_id);
  const aroundId = !before && !after && isId(payload.around_id) ? payload.around_id : undefined;

  const readable = (await getAccess()).can(client.userId, channel_id, 'read_message_history');
  let page = NO_MESSAGES;
  let hasNewer = false;
  if (aroundId) {
    const around = readable ? await getChannelMessagesAround(channel_id, aroundId, MESSAGE_PAGE_SIZE) : null;
    if (!around) return sendError(client, 'Message not found');
    page = around;
    hasNewer = around.hasNewer;
  } else if (readable && after) {
    page = await getChannelMessagesAfter(channel_id, MESSAGE_PAGE_SIZE, after);
    hasNewer = page.hasMore;
  } else if (readable) {
    page = await getChannelMessages(channel_id, MESSAGE_PAGE_SIZE, before);
  }
  const messagesWithAttachments = await enrichMessageAttachmentsForClient(page.messages);

  client.ws.send(JSON.stringify({
    type: 'messages_list',
    payload: {
      channel_id,
      messages: messagesWithAttachments,
      // Older messages. A page after a message says nothing about them.
      has_more: after ? null : page.hasMore,
      // Whether there are newer messages than this page. For a page before a message, that is not known.
      has_newer: before ? null : hasNewer,
      history_hidden: !readable,
      page_size: MESSAGE_PAGE_SIZE,
      is_older_page: Boolean(before),
      request_before_created_at: before?.createdAt ?? null,
      request_before_id: before?.id ?? null,
      request_after_id: after?.id ?? null,
      request_around_id: aroundId ?? null,
      before_created_at: page.oldest?.createdAt ?? null,
      before_id: page.oldest?.id ?? null,
      after_created_at: page.newest?.createdAt ?? null,
      after_id: page.newest?.id ?? null
    }
  }));
};

const handleSendMessage = async (client: ClientConnection, payload: { channel_id: string, content: string, reply_to_message_id?: string | null, attachments?: Array<{ file_name?: string; mime_type?: string; data_base64?: string }> }) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  const content = typeof payload.content === 'string' ? payload.content : '';
  const replyToMessageId = typeof payload.reply_to_message_id === 'string' && payload.reply_to_message_id.trim()
    ? payload.reply_to_message_id.trim()
    : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (!isId(channel_id) || (!content && attachments.length === 0)) return;

  const channel = await getChannelById(channel_id);
  const problem = (channel ? await postingProblem(client.userId, channel, attachments.length > 0) : 'Channel not found')
    ?? messageTextProblem(content, attachments.length > 0);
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

  const message = await createMessage(channel_id, client.userId, content, replyToMessageId);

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

  const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : '';
  if (!isReactionEmoji(emoji)) return sendError(client, 'Invalid reaction payload');
  const target = await requireMessage(client, payload);
  if (!target) return;
  const channelId = target.channel.id;
  const messageId = target.message.id;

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

  const target = await requireMessage(client, payload);
  if (!target) return;
  const { access, channel, message } = target;
  const channelId = channel.id;
  const isAuthor = message.user_id === client.userId;
  if (!isAuthor) {
    if (!(await requireChannelPermission(client, channelId, 'manage_messages', 'Insufficient permissions to delete message', 'Message channel not found'))) return;
    if (!(await moderatableAuthors(access, client.userId, [message.user_id])).size) {
      return sendError(client, 'You can only delete messages from members below your highest role');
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
  if (!isAuthor) {
    await recordAudit({
      actorId: client.userId,
      action: 'message.delete',
      targetType: 'message',
      targetId: message.id,
      targetName: (await getUserById(message.user_id))?.username ?? null,
      details: { channel_id: channelId, channel_name: channel.name, author_id: message.user_id, files: attachments.length }
    });
  }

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
