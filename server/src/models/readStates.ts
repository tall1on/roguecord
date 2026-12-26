import { forgetReadMentions, getUnreadMentions } from './mentions';
import { latestMessage } from './messages';
import { memberStateChanged } from '../signals';
import { dbAll, dbRun } from './store';

export interface ChannelReadState {
  user_id: string;
  channel_id: string;
  last_read_message_id: string | null;
  last_read_message_created_at: string | null;
  updated_at: string;
}

export interface ChannelUnreadState {
  channel_id: string;
  unread: boolean;
  last_read_message_id: string | null;
  last_read_message_created_at: string | null;
  latest_message_id: string | null;
  latest_message_created_at: string | null;
  /** Unread messages that mention this member, the oldest first. */
  mention_message_ids: string[];
}

export const ensureChannelReadState = async (userId: string, channelId: string): Promise<void> => {
  await dbRun(
    `
      INSERT OR IGNORE INTO channel_read_states (
        user_id,
        channel_id,
        last_read_message_id,
        last_read_message_created_at,
        updated_at
      ) VALUES (
        ?,
        ?,
        ${latestMessage('id', '?')},
        ${latestMessage('created_at', '?')},
        CURRENT_TIMESTAMP
      )
    `,
    [userId, channelId, channelId, channelId]
  );
};

export const ensureChannelReadStatesForUser = async (userId: string): Promise<void> => {
  await dbRun(
    `
      INSERT OR IGNORE INTO channel_read_states (
        user_id,
        channel_id,
        last_read_message_id,
        last_read_message_created_at,
        updated_at
      )
      SELECT
        ?,
        c.id,
        ${latestMessage('id', 'c.id')},
        ${latestMessage('created_at', 'c.id')},
        CURRENT_TIMESTAMP
      FROM channels c
      WHERE c.type <> 'thread'
    `,
    [userId]
  );
};

export const markChannelReadUpToMessage = async (input: {
  userId: string;
  channelId: string;
  messageId: string;
  messageCreatedAt: string;
}): Promise<void> => {
  await ensureChannelReadState(input.userId, input.channelId);
  await dbRun(
    `
      UPDATE channel_read_states
      SET
        last_read_message_id = ?,
        last_read_message_created_at = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE user_id = ?
        AND channel_id = ?
        AND (
          last_read_message_created_at IS NULL
          OR last_read_message_created_at < ?
          OR (last_read_message_created_at = ? AND COALESCE((SELECT rowid FROM messages WHERE id = last_read_message_id), 0)
            < (SELECT rowid FROM messages WHERE id = ?))
        )
    `,
    [
      input.messageId,
      input.messageCreatedAt,
      input.userId,
      input.channelId,
      input.messageCreatedAt,
      input.messageCreatedAt,
      input.messageId
    ]
  );
  await forgetReadMentions(input);
  memberStateChanged.emit(input.userId);
};

/** All channels, and the threads that the member follows. */
export const getChannelUnreadStatesForUser = async (userId: string): Promise<ChannelUnreadState[]> => {
  await ensureChannelReadStatesForUser(userId);

  const mentions = await getUnreadMentions(userId);
  const states = await dbAll<Omit<ChannelUnreadState, 'mention_message_ids'>>(
    `
      SELECT
        c.id AS channel_id,
        CASE
          WHEN latest_message.id IS NULL THEN 0
          WHEN crs.last_read_message_created_at IS NULL THEN 1
          WHEN latest_message.created_at > crs.last_read_message_created_at THEN 1
          WHEN latest_message.created_at = crs.last_read_message_created_at
            AND latest_message.rowid > (SELECT rowid FROM messages WHERE id = crs.last_read_message_id) THEN 1
          ELSE 0
        END AS unread,
        crs.last_read_message_id,
        crs.last_read_message_created_at,
        latest_message.id AS latest_message_id,
        latest_message.created_at AS latest_message_created_at
      FROM channels c
      LEFT JOIN channel_read_states crs
        ON crs.user_id = ?
        AND crs.channel_id = c.id
      LEFT JOIN messages latest_message
        ON latest_message.id = ${latestMessage('id', 'c.id')}
      WHERE c.type IN ('text', 'rss') OR c.id IN (SELECT thread_id FROM thread_followers WHERE user_id = ?)
      ORDER BY c.position ASC
    `,
    [userId, userId]
  );
  return states.map((state) => ({ ...state, mention_message_ids: mentions.get(state.channel_id) ?? [] }));
};
