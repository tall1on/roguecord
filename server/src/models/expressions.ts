import crypto from 'node:crypto';
import { db } from '../db';
import { type ExpressionKind, stickerText } from '../expressions/rules';
import { addMessageExtra } from './messages';

/** A custom emoji, a sticker or a sound. */
export interface Expression {
  id: string;
  kind: ExpressionKind;
  name: string;
  /** A related emoji of stickers and sounds. */
  emoji: string | null;
  /** Percent, of sounds only. */
  volume: number;
  animated: number;
  mime_type: string;
  size_bytes: number;
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  storage_name: string;
  creator_id: string;
  created_at: number;
}

export type NewExpression = Omit<Expression, 'created_at'>;

/** Short, because the ids of emoji are part of texts. */
export const createExpressionId = (): string => crypto.randomBytes(9).toString('base64url');

/** The oldest first. */
export const getExpressions = (): Promise<Expression[]> => db.all<Expression>('SELECT * FROM expressions ORDER BY created_at, rowid');

export const getExpression = (id: string): Promise<Expression | undefined> =>
  db.get<Expression>('SELECT * FROM expressions WHERE id = ?', [id]);

export const getExpressionByFile = (storageName: string): Promise<Expression | undefined> =>
  db.get<Expression>('SELECT * FROM expressions WHERE storage_name = ?', [storageName]);


export const countExpressions = async (kind: ExpressionKind): Promise<number> =>
  (await db.get<{ count: number }>('SELECT COUNT(*) AS count FROM expressions WHERE kind = ?', [kind]))?.count ?? 0;

export const isExpressionNameTaken = async (kind: ExpressionKind, name: string, exceptId = ''): Promise<boolean> =>
  !!await db.get('SELECT 1 AS taken FROM expressions WHERE kind = ? AND name = ? AND id <> ?', [kind, name, exceptId]);

/** False if the server has as many as it can have, or if somebody else was faster with the name. */
export const addExpression = async (entry: NewExpression, limit: number): Promise<boolean> => await db.run(`
  INSERT OR IGNORE INTO expressions (id, kind, name, emoji, volume, animated, mime_type, size_bytes, storage_provider, storage_key, storage_name, creator_id, created_at)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM expressions WHERE kind = ?) < ?`, [
  entry.id, entry.kind, entry.name, entry.emoji, entry.volume, entry.animated, entry.mime_type, entry.size_bytes,
  entry.storage_provider, entry.storage_key, entry.storage_name, entry.creator_id, Date.now(), entry.kind, limit
]) > 0;

/** False if it is gone, or if the name is taken. */
export const updateExpression = async (id: string, { name, emoji, volume }: Pick<Expression, 'name' | 'emoji' | 'volume'>): Promise<boolean> =>
  await db.run('UPDATE OR IGNORE expressions SET name = ?, emoji = ?, volume = ? WHERE id = ?', [name, emoji, volume, id]) > 0;

export const updateExpressionStorage = async (id: string, storageProvider: 'data_dir' | 's3', storageKey: string | null): Promise<void> => {
  await db.run('UPDATE expressions SET storage_provider = ?, storage_key = ? WHERE id = ?', [storageProvider, storageKey, id]);
};

/** False if somebody else was faster. */
export const deleteExpression = async (id: string): Promise<boolean> => await db.run('DELETE FROM expressions WHERE id = ?', [id]) > 0;

// --- Stickers in messages ---

export const setMessageSticker = async (messageId: string, stickerId: string): Promise<void> => {
  await db.run('INSERT INTO message_stickers (message_id, sticker_id) VALUES (?, ?)', [messageId, stickerId]);
};

export const isStickerMessage = async (messageId: string): Promise<boolean> =>
  !!await db.get('SELECT 1 AS found FROM message_stickers WHERE message_id = ?', [messageId]);

addMessageExtra('sticker', async (messages) => {
  const rows = await db.all<{ message_id: string; sticker_id: string }>(
    'SELECT message_id, sticker_id FROM message_stickers WHERE message_id IN (SELECT value FROM json_each(?))', [JSON.stringify(messages.map(({ id }) => id))]);
  const texts = new Map(messages.map(({ id, content }) => [id, content]));
  return new Map(rows.map(({ message_id, sticker_id }) => [message_id, { id: sticker_id, name: texts.get(message_id)!.slice(stickerText('').length) }]));
});
