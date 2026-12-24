import { db } from '../db';

export const JOIN_MODES = ['open', 'invite', 'password'] as const;
/** Who can become a member: everyone with the address, people with an invite, or those who know the password too. */
export type JoinMode = typeof JOIN_MODES[number];
export type JoinSettings = { mode: JoinMode; passwordHash: string | null };

export const getJoinSettings = async (): Promise<JoinSettings> => {
  const row = await db.get<{ join_mode: JoinMode; join_password: string | null }>('SELECT join_mode, join_password FROM servers LIMIT 1');
  return { mode: row?.join_mode ?? 'open', passwordHash: row?.join_password ?? null };
};

export const setJoinSettings = async ({ mode, passwordHash }: JoinSettings): Promise<void> => {
  await db.run('UPDATE servers SET join_mode = ?, join_password = ?', [mode, passwordHash]);
};
