import crypto from 'node:crypto';
import type { RichEmbed } from '../messages/richEmbeds';
import { prisma } from '../db';
import { sqlStore } from '../sql';
import type { MessageRow } from './messages';
import { dbAll, dbRun } from './store';

/** Where a message came from, if no member wrote it: a webhook with the name and picture it had, or a command. */
export type MessageOrigin = {
  webhook_id: string | null;
  name: string | null;
  /** An address somebody else chose. Clients only get it through `pictureUrl`. */
  avatar_url: string | null;
  command: string | null;
  command_user_id: string | null;
};

type OriginRow = MessageOrigin & { message_id: string; avatar_version: string | null };

const idList = (ids: readonly string[]) => JSON.stringify(ids);

export const getMessageOrigins = async (messageIds: readonly string[]): Promise<Map<string, OriginRow>> => {
  if (!messageIds.length) return new Map();
  const rows = await dbAll<OriginRow>(`SELECT o.*, w.avatar_version FROM message_origins o LEFT JOIN webhooks w ON w.id = o.webhook_id
    WHERE o.message_id IN (SELECT value FROM json_each(?))`, [idList(messageIds)]);
  return new Map(rows.map((row) => [row.message_id, row]));
};

export const getStoredEmbeds = async (messageIds: readonly string[]): Promise<Map<string, RichEmbed[]>> => {
  if (!messageIds.length) return new Map();
  const rows = await dbAll<{ message_id: string; embeds: string }>(
    'SELECT message_id, embeds FROM message_embeds WHERE message_id IN (SELECT value FROM json_each(?))', [idList(messageIds)]);
  return new Map(rows.map(({ message_id, embeds }) => [message_id, JSON.parse(embeds) as RichEmbed[]]));
};

const SAVE_EMBEDS = `INSERT INTO message_embeds (message_id, embeds, search_text) SELECT id, ?, ? FROM messages WHERE id = ?
  ON CONFLICT (message_id) DO UPDATE SET embeds = excluded.embeds, search_text = excluded.search_text`;

/** Replaces the embeds of a message. An empty list removes them. */
export const saveMessageEmbeds = (messageId: string, embeds: readonly RichEmbed[], searchText: string): Promise<void> => embeds.length
  ? dbRun(SAVE_EMBEDS, [JSON.stringify(embeds), searchText, messageId])
  : dbRun('DELETE FROM message_embeds WHERE message_id = ?', [messageId]);

/** Stores a message with its origin and embeds at once, so that nobody can see one without the other. It mentions nobody yet. */
export const createMessageWithOrigin = async (input: {
  channelId: string; userId: string; content: string; origin: Partial<MessageOrigin>; embeds: readonly RichEmbed[]; searchText: string;
}): Promise<MessageRow> => {
  const id = crypto.randomUUID();
  const { webhook_id = null, name = null, avatar_url = null, command = null, command_user_id = null } = input.origin;
  return prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    await store.run('INSERT INTO messages (id, channel_id, user_id, content) VALUES (?, ?, ?, ?)', [id, input.channelId, input.userId, input.content]);
    await store.run('INSERT INTO message_origins (message_id, webhook_id, name, avatar_url, command, command_user_id) VALUES (?, ?, ?, ?, ?, ?)',
      [id, webhook_id, name, avatar_url, command, command_user_id]);
    if (input.embeds.length) await store.run(SAVE_EMBEDS, [JSON.stringify(input.embeds), input.searchText, id]);
    return (await store.get<MessageRow>('SELECT * FROM messages WHERE id = ?', [id]))!;
  });
};
