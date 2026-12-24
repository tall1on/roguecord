import { invalidateAccess } from '../access';
import { db, prisma } from '../db';
import { sqlStore } from '../sql';

export interface PrivilegeKey {
  id: string;
  hash: string;
  role_id: string;
  creator_id: string;
  note: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: number | null;
  created_at: number;
}

export const createPrivilegeKey = async (key: Omit<PrivilegeKey, 'uses' | 'created_at'>): Promise<PrivilegeKey> => {
  await db.run('INSERT INTO privilege_keys (id, hash, role_id, creator_id, note, max_uses, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [key.id, key.hash, key.role_id, key.creator_id, key.note, key.max_uses, key.expires_at, Date.now()]);
  return (await getPrivilegeKey(key.id))!;
};

export const getPrivilegeKey = (id: string): Promise<PrivilegeKey | undefined> => db.get('SELECT * FROM privilege_keys WHERE id = ?', [id]);
export const getPrivilegeKeys = (): Promise<PrivilegeKey[]> => db.all('SELECT * FROM privilege_keys ORDER BY created_at DESC');
export const deletePrivilegeKey = async (id: string): Promise<boolean> => await db.run('DELETE FROM privilege_keys WHERE id = ?', [id]) > 0;

/** Uses the key once and adds its role, or does neither. */
export const redeemPrivilegeKey = async (id: string, userId: string): Promise<'granted' | 'has_role' | 'used_up'> => {
  const result = await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    const key = await store.get<PrivilegeKey>(`SELECT * FROM privilege_keys WHERE id = ? AND (max_uses IS NULL OR uses < max_uses)
      AND (expires_at IS NULL OR expires_at > ?) AND role_id IN (SELECT id FROM server_roles)`, [id, Date.now()]);
    if (!key) return 'used_up';
    if (!await store.run('INSERT OR IGNORE INTO user_server_roles (user_id, server_role_id) VALUES (?, ?)', [userId, key.role_id])) return 'has_role';
    await store.run('UPDATE privilege_keys SET uses = uses + 1 WHERE id = ?', [id]);
    return 'granted';
  });
  if (result === 'granted') invalidateAccess();
  return result;
};
