import { prisma } from '../db';
import { sqlStore } from '../sql';
import { dbAll, dbRun } from './store';

/** What a message mentions, for clients. `everyone` also stands for @here. */
export interface MessageMentions {
  users: string[];
  roles: string[];
  everyone: boolean;
}

const READ_MENTIONS_KEPT = '-30 days';
/** More than this many are not counted one by one. */
const MAX_UNREAD_PER_CHANNEL = 100;

export const getMessageMentions = async (messageIds: string[]): Promise<Map<string, MessageMentions>> => {
  const result = new Map(messageIds.map((id): [string, MessageMentions] => [id, { users: [], roles: [], everyone: false }]));
  const rows = await dbAll<{ message_id: string; kind: string; target_id: string }>(
    'SELECT * FROM message_mentions WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY rowid', [JSON.stringify(messageIds)]);
  for (const { message_id, kind, target_id } of rows) {
    const mentions = result.get(message_id)!;
    if (kind === 'everyone') mentions.everyone = true;
    else (kind === 'user' ? mentions.users : mentions.roles).push(target_id);
  }
  return result;
};

/**
 * Stores what a message mentions and whom it notifies, instead of what was stored before. Who was already notified
 * stays so; `notifyNew` decides about the others.
 */
export const setMessageMentions = async (
  message: { id: string; channel_id: string },
  { users, roles, everyone }: MessageMentions,
  recipients: string[],
  notifyNew: boolean
): Promise<void> => {
  const targets = [...users.map((id) => ['user', id]), ...roles.map((id) => ['role', id]), ...(everyone ? [['everyone', '']] : [])];
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    await store.run('DELETE FROM message_mentions WHERE message_id = ?', [message.id]);
    if (targets.length) await store.run(`INSERT INTO message_mentions (message_id, kind, target_id)
      SELECT ?, value ->> 0, value ->> 1 FROM json_each(?)`, [message.id, JSON.stringify(targets)]);
    await store.run('DELETE FROM mention_recipients WHERE message_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))',
      [message.id, JSON.stringify(recipients)]);
    if (!notifyNew || !recipients.length) return;
    await store.run(`INSERT OR IGNORE INTO mention_recipients (user_id, channel_id, message_id)
      SELECT value, ?, ? FROM json_each(?)`, [message.channel_id, message.id, JSON.stringify(recipients)]);
    // Without a read state a channel would count as read when they connect the next time.
    await store.run(`INSERT OR IGNORE INTO channel_read_states (user_id, channel_id, last_read_message_id, last_read_message_created_at)
      SELECT r.value, ?, p.id, p.created_at FROM json_each(?) r LEFT JOIN messages p ON p.id = (SELECT id FROM messages
        WHERE channel_id = ? AND rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
    [message.channel_id, JSON.stringify(recipients), message.channel_id, message.id]);
  });
};

/** The unread messages that notified a member, per channel, the oldest first. */
export const getUnreadMentions = async (userId: string): Promise<Map<string, string[]>> => {
  const rows = await dbAll<{ channel_id: string; message_id: string }>(
    `
      SELECT r.channel_id, r.message_id
      FROM mention_recipients r
      JOIN messages m ON m.id = r.message_id
      LEFT JOIN channel_read_states s ON s.user_id = r.user_id AND s.channel_id = r.channel_id
      WHERE r.user_id = ?
        AND (
          s.last_read_message_created_at IS NULL
          OR m.created_at > s.last_read_message_created_at
          OR (m.created_at = s.last_read_message_created_at
            AND m.rowid > (SELECT rowid FROM messages WHERE id = s.last_read_message_id))
        )
      ORDER BY m.created_at DESC, m.rowid DESC
    `,
    [userId]
  );
  const result = new Map<string, string[]>();
  for (const { channel_id, message_id } of rows) {
    const ids = result.get(channel_id);
    if (!ids) result.set(channel_id, [message_id]);
    else if (ids.length < MAX_UNREAD_PER_CHANNEL) ids.push(message_id);
  }
  for (const ids of result.values()) ids.reverse();
  return result;
};

/** Read mentions are kept for a while, so that a channel can be marked as unread again. */
export const forgetReadMentions = async (read: { userId: string; channelId: string; messageCreatedAt: string }): Promise<void> => {
  await dbRun(
    `DELETE FROM mention_recipients WHERE user_id = ? AND channel_id = ? AND EXISTS (SELECT 1 FROM messages m
      WHERE m.id = mention_recipients.message_id AND m.created_at < ? AND m.created_at < datetime('now', ?))`,
    [read.userId, read.channelId, read.messageCreatedAt, READ_MENTIONS_KEPT]
  );
};

export const setRoleMentionable = async (roleId: string, mentionable: boolean): Promise<void> => {
  await dbRun('UPDATE server_roles SET mentionable = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [Number(mentionable), roleId]);
};
