import { db } from '../db';

/** What this server relays for private messages besides text. */
export type InboxSettings = {
  files: boolean;
  /** Megabytes for one file, and for all waiting files of one member. */
  file_size: number;
  file_quota: number;
  /** After this time, the server deletes a file. */
  file_days: number;
  calls: boolean;
};
export const INBOX_LIMITS = {
  file_size: { min: 1, max: 200 },
  file_quota: { min: 1, max: 10_000 },
  file_days: { min: 1, max: 90 }
} as const;

export const getInboxSettings = async (): Promise<InboxSettings> => {
  const row = await db.get<Record<'dm_files' | 'dm_calls' | 'dm_file_size' | 'dm_file_quota' | 'dm_file_days', number>>(
    'SELECT dm_files, dm_calls, dm_file_size, dm_file_quota, dm_file_days FROM servers LIMIT 1');
  return {
    files: row?.dm_files === 1, calls: row?.dm_calls === 1,
    file_size: row?.dm_file_size ?? 25, file_quota: row?.dm_file_quota ?? 250, file_days: row?.dm_file_days ?? 30
  };
};

export const setInboxSettings = async ({ files, calls, file_size, file_quota, file_days }: InboxSettings): Promise<void> => {
  await db.run('UPDATE servers SET dm_files = ?, dm_calls = ?, dm_file_size = ?, dm_file_quota = ?, dm_file_days = ?',
    [Number(files), Number(calls), file_size, file_quota, file_days]);
};
