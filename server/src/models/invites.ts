import crypto from 'node:crypto';
import { db } from '../db';
import { randomCode } from '../secrets';

export interface Invite {
  id: string;
  code: string;
  creator_id: string;
  role_ids: string[];
  max_uses: number | null;
  uses: number;
  expires_at: number | null;
  created_at: number;
}

type InviteRow = Omit<Invite, 'role_ids'> & { role_ids: string };

const DAY_MS = 24 * 60 * 60_000;
/** Dead invites stay in the list this long, so that people can see what happened to them. */
const KEEP_DEAD_MS = 7 * DAY_MS;

const mapInvite = (row: InviteRow): Invite => ({ ...row, role_ids: JSON.parse(row.role_ids) });
const columns = 'id, code, creator_id, role_ids, max_uses, uses, expires_at, created_at';

export const createInvite = async (input: Pick<Invite, 'creator_id' | 'role_ids' | 'max_uses' | 'expires_at'>): Promise<Invite> => {
  const now = Date.now();
  await db.run('DELETE FROM invites WHERE expires_at < ? OR (uses >= max_uses AND last_used_at < ?)', [now - KEEP_DEAD_MS, now - KEEP_DEAD_MS]);
  const id = crypto.randomUUID();
  await db.run('INSERT INTO invites (id, code, creator_id, role_ids, max_uses, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, randomCode(12), input.creator_id, JSON.stringify(input.role_ids), input.max_uses, input.expires_at, now]);
  return (await getInvite(id))!;
};

export const getInvite = async (id: string): Promise<Invite | undefined> => {
  const row = await db.get<InviteRow>(`SELECT ${columns} FROM invites WHERE id = ?`, [id]);
  return row && mapInvite(row);
};

export const getInviteByCode = async (code: string): Promise<Invite | undefined> => {
  const row = await db.get<InviteRow>(`SELECT ${columns} FROM invites WHERE code = ?`, [code]);
  return row && mapInvite(row);
};

export const getInvites = async (creatorId?: string): Promise<Invite[]> => (
  await db.all<InviteRow>(`SELECT ${columns} FROM invites ${creatorId ? 'WHERE creator_id = ?' : ''} ORDER BY created_at DESC`, creatorId ? [creatorId] : [])
).map(mapInvite);

export const countInvites = async (creatorId: string): Promise<number> =>
  (await db.get<{ count: number }>('SELECT COUNT(*) AS count FROM invites WHERE creator_id = ?', [creatorId]))!.count;

/** Takes one use, unless the invite expired or was used up in the meantime. */
export const claimInvite = async (id: string): Promise<boolean> => {
  const now = Date.now();
  return await db.run(`UPDATE invites SET uses = uses + 1, last_used_at = ?
    WHERE id = ? AND (max_uses IS NULL OR uses < max_uses) AND (expires_at IS NULL OR expires_at > ?)`, [now, id, now]) > 0;
};

/** Gives the use back when joining failed after all. */
export const releaseInvite = async (id: string): Promise<void> => {
  await db.run('UPDATE invites SET uses = uses - 1 WHERE id = ? AND uses > 0', [id]);
};

export const deleteInvite = async (id: string): Promise<boolean> => await db.run('DELETE FROM invites WHERE id = ?', [id]) > 0;
