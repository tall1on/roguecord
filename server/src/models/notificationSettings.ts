import { db } from '../db';

export const NOTIFICATION_LEVELS = ['all', 'mentions', 'none'] as const;
export type NotificationLevel = typeof NOTIFICATION_LEVELS[number];

export interface NotificationSetting {
  /** Null for the whole server. */
  channel_id: string | null;
  /** Null in a channel means like the server. */
  level: NotificationLevel | null;
  suppress_everyone: boolean | null;
  /** When a mute ends, in milliseconds. 0 is for good, null is not muted. */
  muted_until: number | null;
}

type Row = Omit<NotificationSetting, 'channel_id' | 'suppress_everyone'> & { channel_id: string; suppress_everyone: number | null };

const mapRow = (row: Row): NotificationSetting => ({
  channel_id: row.channel_id || null,
  level: row.level,
  suppress_everyone: row.suppress_everyone === null ? null : row.suppress_everyone === 1,
  muted_until: row.muted_until
});

export const getNotificationSettings = async (userId: string): Promise<NotificationSetting[]> => (
  await db.all<Row>('SELECT channel_id, level, suppress_everyone, muted_until FROM notification_settings WHERE user_id = ?', [userId])
).map(mapRow);

/** Writes only the given fields, so that changes that arrive together do not undo each other. */
export const changeNotificationSetting = async (
  userId: string,
  channelId: string | null,
  changes: Partial<Omit<NotificationSetting, 'channel_id'>>
): Promise<void> => {
  const fields = (['level', 'suppress_everyone', 'muted_until'] as const).filter((field) => changes[field] !== undefined);
  if (!fields.length) return;
  await db.run(`INSERT INTO notification_settings (user_id, channel_id, ${fields.join(', ')}) VALUES (?, ?, ${fields.map(() => '?').join(', ')})
    ON CONFLICT (user_id, channel_id) DO UPDATE SET ${fields.map((field) => `${field} = excluded.${field}`).join(', ')}`,
    [userId, channelId ?? '', ...fields.map((field) => typeof changes[field] === 'boolean' ? Number(changes[field]) : changes[field])]);
  await db.run('DELETE FROM notification_settings WHERE user_id = ? AND level IS NULL AND suppress_everyone IS NULL AND muted_until IS NULL', [userId]);
};
