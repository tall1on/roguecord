import crypto from 'node:crypto';
import { getAccess } from '../access';
import { prisma } from '../db';
import { type MessageWithUserAndEmbeds, withMessageEmbeds } from '../messages/embeds';
import { announceMentions } from '../messages/mentions';
import { sqlStore } from '../sql';
import { getMessageMentions, type MessageMentions } from './mentions';
import { hydrateUsersWithServerRoles } from './roles';
import { getServer } from './server';
import { dbAll, dbGet, dbRun, getPersistedS3ConfigForMessageSerialization } from './store';
import { resolveUserAvatarForClientWithCache, type User, type UserAvatarClientUrlCache, userColumns } from './users';

// --- Messages ---
export interface Message {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  reply_to_message_id?: string | null;
  attachments?: MessageAttachment[];
  reactions: MessageReaction[];
  mentions?: MessageMentions;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  user_ids: string[];
}

export interface MessageReplyReference {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  user: User;
  attachments?: MessageAttachment[];
}

export interface MessageAttachment {
  id: string;
  message_id: string;
  original_name: string;
  storage_name: string;
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  mime_type: string | null;
  size_bytes: number;
  created_at: string;
}

export interface MessageAttachmentWithChannel extends MessageAttachment {
  channel_id: string;
}

export interface MessageWithUser extends Message {
  user: User;
}

export interface MessageWithUserAndEmbedData extends MessageWithUser {
  embeds: MessageWithUserAndEmbeds['embeds'];
}

// Timestamps only have seconds, so messages of the same second are told apart by rowid (insertion order).
export const latestMessage = (column: string, channel: string) =>
  `(SELECT ${column} FROM messages WHERE channel_id = ${channel} ORDER BY created_at DESC, rowid DESC LIMIT 1)`;

export interface MessagePageCursor {
  createdAt: string;
  id: string;
}

export interface MessagePage {
  messages: MessageWithUserAndEmbedData[];
  hasMore: boolean;
}

export interface MessageWithUserAndAttachmentData extends MessageWithUserAndEmbedData {
  attachments?: MessageAttachment[];
  reply_to_message?: MessageReplyReference | null;
}

const enrichMessagesWithReactions = async <T extends { id: string }>(messages: T[]): Promise<Array<T & { reactions: MessageReaction[] }>> => {
  const ids = messages.map((message) => message.id);
  const [reactionMap, mentions] = [await getMessageReactions(ids), await getMessageMentions(ids)];
  return messages.map((message) => ({
    ...message,
    reactions: reactionMap[message.id] || [],
    mentions: mentions.get(message.id)
  }));
};

export const createMessage = async (channel_id: string, user_id: string, content: string, replyToMessageId: string | null = null): Promise<Message> => {
  const id = crypto.randomUUID();
  await dbRun('INSERT INTO messages (id, channel_id, user_id, content, reply_to_message_id) VALUES (?, ?, ?, ?, ?)', [id, channel_id, user_id, content, replyToMessageId]);
  const message = (await dbGet<Omit<Message, 'reactions'>>('SELECT * FROM messages WHERE id = ?', [id]))!;
  return {
    ...message,
    reactions: [],
    mentions: await announceMentions(message)
  };
};

export const getMessageReactions = async (messageIds: string[]): Promise<Record<string, MessageReaction[]>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await dbAll<{ message_id: string; emoji: string; user_id: string }>(
    `
      SELECT message_id, emoji, user_id
      FROM message_reactions
      WHERE message_id IN (${placeholders})
      ORDER BY message_id ASC, emoji ASC, created_at ASC, user_id ASC
    `,
    messageIds
  );

  const reactionMap: Record<string, Map<string, string[]>> = {};
  for (const row of rows) {
    if (!reactionMap[row.message_id]) {
      reactionMap[row.message_id] = new Map<string, string[]>();
    }
    const byEmoji = reactionMap[row.message_id]!;
    const users = byEmoji.get(row.emoji) || [];
    users.push(row.user_id);
    byEmoji.set(row.emoji, users);
  }

  return messageIds.reduce<Record<string, MessageReaction[]>>((acc, messageId) => {
    const byEmoji = reactionMap[messageId];
    acc[messageId] = byEmoji
      ? Array.from(byEmoji.entries()).map(([emoji, user_ids]) => ({
          emoji,
          count: user_ids.length,
          user_ids
        }))
      : [];
    return acc;
  }, {});
};

export const getMessageReactionSummary = async (messageId: string): Promise<MessageReaction[]> => {
  const reactions = await getMessageReactions([messageId]);
  return reactions[messageId] || [];
};

export const toggleMessageReaction = async (messageId: string, userId: string, emoji: string): Promise<MessageReaction[]> => {
  const normalizedEmoji = emoji.trim();
  if (!normalizedEmoji) {
    throw new Error('Emoji is required');
  }

  const existing = await dbGet<{ message_id: string }>(
    'SELECT message_id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
    [messageId, userId, normalizedEmoji]
  );

  if (existing) {
    await dbRun('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [messageId, userId, normalizedEmoji]);
  } else {
    await dbRun('INSERT INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)', [messageId, userId, normalizedEmoji]);
  }

  return getMessageReactionSummary(messageId);
};

export const getMessageReplyReferences = async (
  messageIds: string[],
  avatarUrlCache: UserAvatarClientUrlCache | null = null
): Promise<Record<string, MessageReplyReference | null>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await dbAll<any>(
    `
      SELECT
        m.id AS message_id,
        r.id AS reply_id,
        r.channel_id AS reply_channel_id,
        r.user_id AS reply_user_id,
        r.content AS reply_content,
        r.created_at AS reply_created_at,
        u.id AS reply_user_join_id,
        u.username AS reply_username,
        u.avatar_url AS reply_avatar_url,
        u.avatar_mime_type AS reply_avatar_mime_type,
        u.avatar_storage_provider AS reply_avatar_storage_provider,
        u.avatar_storage_key AS reply_avatar_storage_key,
        u.avatar_storage_name AS reply_avatar_storage_name,
        u.public_key AS reply_public_key,
        u.presence_status AS reply_presence_status,
        u.role AS reply_role,
        u.created_at AS reply_user_created_at
      FROM messages m
      LEFT JOIN messages r ON r.id = m.reply_to_message_id
      LEFT JOIN users u ON u.id = r.user_id
      WHERE m.id IN (${placeholders})
    `,
    messageIds
  );

  const replyIds = rows
    .map((row) => row.reply_id as string | null)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const attachmentMap = await getMessageAttachments(replyIds);
  const persistedS3Config = await getPersistedS3ConfigForMessageSerialization();

  const entries = await Promise.all(rows.map(async (row) => {
    if (!row.reply_id || !row.reply_user_join_id) {
      return [row.message_id, null] as const;
    }

    const resolvedReplyUser = await resolveUserAvatarForClientWithCache({
      id: row.reply_user_join_id,
      username: row.reply_username,
      avatar_url: row.reply_avatar_url,
      avatar_mime_type: row.reply_avatar_mime_type ?? null,
      avatar_storage_provider: row.reply_avatar_storage_provider === 's3' || row.reply_avatar_storage_provider === 'data_dir' ? row.reply_avatar_storage_provider : null,
      avatar_storage_key: row.reply_avatar_storage_key ?? null,
      avatar_storage_name: row.reply_avatar_storage_name ?? null,
      driver_avatar_url: null,
      driver_avatar_mime_type: null,
      driver_avatar_storage_provider: null,
      driver_avatar_storage_key: null,
      driver_avatar_storage_name: null,
      status_emoji: null,
      status_text: null,
      public_key: row.reply_public_key,
      presence_status: row.reply_presence_status ?? 'offline',
      role: row.reply_role,
      created_at: row.reply_user_created_at
    }, persistedS3Config, avatarUrlCache);

    return [row.message_id, {
      id: row.reply_id,
      channel_id: row.reply_channel_id,
      user_id: row.reply_user_id,
      content: row.reply_content,
      created_at: row.reply_created_at,
      user: resolvedReplyUser,
      attachments: attachmentMap[row.reply_id] || []
    }] as const;
  }));

  return Object.fromEntries(entries);
};

export const createMessageAttachment = async (input: {
  messageId: string;
  originalName: string;
  storageName: string;
  storageProvider?: 'data_dir' | 's3';
  storageKey?: string | null;
  mimeType?: string | null;
  sizeBytes: number;
}): Promise<MessageAttachment> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO message_attachments (
        id,
        message_id,
        original_name,
        storage_name,
        storage_provider,
        storage_key,
        mime_type,
        size_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      id,
      input.messageId,
      input.originalName,
      input.storageName,
      input.storageProvider || 'data_dir',
      input.storageKey || null,
      input.mimeType || null,
      input.sizeBytes
    ]
  );
  return (await dbGet<MessageAttachment>('SELECT * FROM message_attachments WHERE id = ?', [id]))!;
};

export const getMessageAttachments = async (messageIds: string[]): Promise<Record<string, MessageAttachment[]>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  let rows: MessageAttachment[];
  rows = await dbAll<MessageAttachment>(
    `SELECT * FROM message_attachments WHERE message_id IN (${placeholders}) ORDER BY created_at ASC, rowid ASC`,
    messageIds
  );

  return rows.reduce<Record<string, MessageAttachment[]>>((acc, row) => {
    if (!acc[row.message_id]) {
      acc[row.message_id] = [];
    }
    acc[row.message_id]!.push(row);
    return acc;
  }, {});
};

export const getAllMessageAttachments = async (): Promise<MessageAttachmentWithChannel[]> => {
  return await dbAll<MessageAttachmentWithChannel>(
    `
      SELECT a.*, m.channel_id
      FROM message_attachments a
      INNER JOIN messages m ON m.id = a.message_id
      ORDER BY a.created_at ASC, a.id ASC
    `
  );
};

export const getMessageById = async (id: string): Promise<Message | undefined> => {
  const message = await dbGet<Omit<Message, 'reactions'>>('SELECT * FROM messages WHERE id = ?', [id]);
  if (!message) return undefined;
  const [enrichedMessage] = await enrichMessagesWithReactions([message]);
  return enrichedMessage;
};

export const deleteMessageAttachmentById = async (id: string): Promise<void> => {
  await dbRun('DELETE FROM message_attachments WHERE id = ?', [id]);
};

export const updateMessageAttachmentStorage = async (input: {
  attachmentId: string;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE message_attachments
      SET storage_provider = ?,
          storage_key = ?
      WHERE id = ?
    `,
    [input.storageProvider, input.storageKey, input.attachmentId]
  );
};

/** Deletes messages with their reactions and attachments. Returns the attachments, whose files the caller removes. */
export const deleteMessagesWhere = async (where: string, params: string[]) => prisma.$transaction(async tx => {
  const store = sqlStore(tx);
  const selected = `SELECT id FROM messages WHERE ${where}`;
  const attachments = await store.all<MessageAttachment & { channel_id: string }>(`SELECT a.*, m.channel_id FROM message_attachments a
    JOIN messages m ON m.id = a.message_id WHERE m.id IN (${selected})`, params);
  await store.run(`DELETE FROM message_attachments WHERE message_id IN (${selected})`, params);
  await store.run(`DELETE FROM message_reactions WHERE message_id IN (${selected})`, params);
  await store.run(`DELETE FROM messages WHERE ${where}`, params);
  return attachments;
});

export const deleteMessageById = (id: string) => deleteMessagesWhere('id = ?', [id]);

export const getChannelMessages = async (
  channel_id: string,
  limit: number = 25,
  before?: MessagePageCursor
): Promise<MessagePage> => {
  const normalizedLimit = Math.max(1, Math.min(25, Math.floor(limit)));

  const queryParams: Array<string | number> = [channel_id];
  let whereCursorClause = '';
  if (before) {
    // If the message at the cursor is gone, repeat its second: clients skip what they already have.
    whereCursorClause = `AND (created_at < ? OR (created_at = ?
      AND rowid < COALESCE((SELECT rowid FROM messages WHERE id = ?), 9223372036854775807)))`;
    queryParams.push(before.createdAt, before.createdAt, before.id);
  }

  queryParams.push(normalizedLimit + 1);

  const messages = await dbAll<Omit<Message, 'reactions'>>(
    `
      SELECT *
      FROM messages
      WHERE channel_id = ?
      ${whereCursorClause}
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `,
    queryParams
  );

  const hasMore = messages.length > normalizedLimit;
  const pageMessages = hasMore ? messages.slice(0, normalizedLimit) : messages;
  const avatarUrlCache: UserAvatarClientUrlCache = new Map();
  const replyMap = await getMessageReplyReferences(pageMessages.map((message) => message.id), avatarUrlCache);
  const messagesWithReactions = await enrichMessagesWithReactions(pageMessages);
  const persistedS3Config = await getPersistedS3ConfigForMessageSerialization();
  
  const authorIds = [...new Set(messagesWithReactions.map(message => message.user_id))];
  const authors = authorIds.length ? await dbAll<User>(
    `SELECT ${userColumns} FROM users WHERE id IN (${authorIds.map(() => '?').join(',')})`, authorIds) : [];
  const resolved = await Promise.all(authors.map(user => resolveUserAvatarForClientWithCache(user, persistedS3Config, avatarUrlCache)));
  const server = await getServer();
  // With roles, like live messages, so that names keep their colour after a reload.
  const hydrated: User[] = server ? await hydrateUsersWithServerRoles(server.id, resolved) : resolved;
  const users = new Map(hydrated.map(user => [user.id, user]));
  const access = await getAccess();
  const messagesWithUsers: MessageWithUserAndEmbedData[] = await Promise.all(messagesWithReactions
    .filter(message => users.has(message.user_id))
    .map(message => withMessageEmbeds({ ...message, user: users.get(message.user_id)!, reply_to_message: replyMap[message.id] || null },
      access.embedsLinksOf(users.get(message.user_id)!, channel_id))));

  return {
    messages: messagesWithUsers.reverse(), // Return in chronological order
    hasMore
  };
};
