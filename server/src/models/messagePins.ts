import { db } from '../db';
import type { MessageRow } from './messages';
import { dbAll, dbGet, dbRun } from './store';

export const MAX_PINNED_MESSAGES = 50;

/** Pins a message. Returns false if the channel has no room for another one. */
export const pinMessage = async (channelId: string, messageId: string, userId: string): Promise<boolean> => {
  const pinned = await db.run(
    `UPDATE messages SET pinned_at = CURRENT_TIMESTAMP, pinned_by = ? WHERE id = ? AND channel_id = ? AND pinned_at IS NULL
      AND (SELECT COUNT(*) FROM messages WHERE channel_id = ? AND pinned_at IS NOT NULL) < ?`,
    [userId, messageId, channelId, channelId, MAX_PINNED_MESSAGES]);
  return pinned > 0 || Boolean((await getMessagePin(messageId))?.pinned_at);
};

export const unpinMessage = (messageId: string) => dbRun('UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = ?', [messageId]);

export const getMessagePin = (messageId: string) =>
  dbGet<Pick<MessageRow, 'pinned_at' | 'pinned_by'>>('SELECT pinned_at, pinned_by FROM messages WHERE id = ?', [messageId]);

/** The pinned messages of a channel, the last pinned first. */
export const getPinnedMessages = (channelId: string) => dbAll<MessageRow>(
  'SELECT * FROM messages WHERE channel_id = ? AND pinned_at IS NOT NULL ORDER BY pinned_at DESC, rowid DESC LIMIT ?', [channelId, MAX_PINNED_MESSAGES]);
