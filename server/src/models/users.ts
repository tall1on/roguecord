import crypto from 'node:crypto';
import { invalidateAccess } from '../access';
import { keyId } from '../authKeys';
import { buildDriverAvatarClientUrl } from '../storage/driverAvatarStorage';
import { memberStateChanged } from '../signals';
import type { S3StorageConfig } from '../storage/s3Storage';
import { buildUserAvatarClientUrl } from '../storage/userAvatarStorage';
import { dbAll, dbGet, dbRun } from './store';

// --- Users ---
export interface User {
  id: string;
  /** The nickname if there is one. */
  username: string;
  /** The name that belongs to the account and is the same on every server. */
  account_name?: string;
  nickname?: string | null;
  public_key: string;
  avatar_url: string | null;
  avatar_mime_type: string | null;
  avatar_storage_provider: 'data_dir' | 's3' | null;
  avatar_storage_key: string | null;
  avatar_storage_name: string | null;
  driver_avatar_url: string | null;
  driver_avatar_mime_type: string | null;
  driver_avatar_storage_provider: 'data_dir' | 's3' | null;
  driver_avatar_storage_key: string | null;
  driver_avatar_storage_name: string | null;
  status_emoji: string | null;
  status_text: string | null;
  presence_status: 'online' | 'idle' | 'dnd' | 'invisible';
  role: string;
  /** Whether a program uses this account, as 0 or 1. */
  is_bot?: number;
  created_at: string;
}

// Without last_ip: user rows are sent to every member, addresses are for moderators only.
export const userColumns = `id, COALESCE(nickname, username) AS username, username AS account_name, nickname, public_key, public_key_id, avatar_url, avatar_mime_type, avatar_storage_provider,
  avatar_storage_key, avatar_storage_name, driver_avatar_url, driver_avatar_mime_type, driver_avatar_storage_provider,
  driver_avatar_storage_key, driver_avatar_storage_name, status_emoji, status_text, presence_status, role,
  (is_bot = 1 OR COALESCE(role, '') = 'bot') AS is_bot, created_at`;

/** What others see for a joined `users` table with this alias. */
export const shownName = (table: string) => `COALESCE(${table}.nickname, ${table}.username)`;

/** A condition for bans that count now. Timed ones end by themselves. */
export const activeBan = "active = 1 AND (expires_at IS NULL OR expires_at > unixepoch('subsec') * 1000)";

export const setUserNickname = (id: string, nickname: string | null) => dbRun('UPDATE users SET nickname = ? WHERE id = ?', [nickname, id]);

export const getLastIps = async (userId?: string): Promise<Map<string, string>> => {
  const rows = await dbAll<{ id: string; last_ip: string }>(
    `SELECT id, last_ip FROM users WHERE last_ip IS NOT NULL${userId ? ' AND id = ?' : ''}`, userId ? [userId] : []);
  return new Map(rows.map(row => [row.id, row.last_ip]));
};

const resolveUserAvatarForClient = async (user: User, persistedS3Config: S3StorageConfig | null): Promise<User> => {
  const avatar_url = await buildUserAvatarClientUrl({
    userId: user.id,
    avatarUrl: user.avatar_url,
    avatarStorageProvider: user.avatar_storage_provider,
    avatarStorageKey: user.avatar_storage_key,
    avatarStorageName: user.avatar_storage_name,
    avatarMimeType: user.avatar_mime_type,
    persistedS3Config
  });

  const driver_avatar_url = await buildDriverAvatarClientUrl({
    userId: user.id,
    driverAvatarUrl: user.driver_avatar_url,
    driverAvatarStorageProvider: user.driver_avatar_storage_provider,
    driverAvatarStorageKey: user.driver_avatar_storage_key,
    driverAvatarStorageName: user.driver_avatar_storage_name,
    driverAvatarMimeType: user.driver_avatar_mime_type,
    persistedS3Config
  });

  return {
    ...user,
    avatar_url,
    driver_avatar_url
  };
};

export type UserAvatarClientUrlCache = Map<string, Pick<User, 'avatar_url' | 'driver_avatar_url'>>;

const buildUserAvatarClientUrlCacheKey = (user: User): string => {
  const storageProvider = user.avatar_storage_provider || 'none';
  const storageKey = user.avatar_storage_key || '';
  const storageName = user.avatar_storage_name || '';
  const avatarUrl = user.avatar_url || '';
  const driverStorageProvider = user.driver_avatar_storage_provider || 'none';
  const driverStorageKey = user.driver_avatar_storage_key || '';
  const driverStorageName = user.driver_avatar_storage_name || '';
  const driverAvatarUrl = user.driver_avatar_url || '';
  return `${user.id}|${storageProvider}|${storageKey}|${storageName}|${avatarUrl}|${driverStorageProvider}|${driverStorageKey}|${driverStorageName}|${driverAvatarUrl}`;
};

export const resolveUserAvatarForClientWithCache = async (
  user: User,
  persistedS3Config: S3StorageConfig | null,
  avatarUrlCache: UserAvatarClientUrlCache | null
): Promise<User> => {
  if (!avatarUrlCache) {
    return resolveUserAvatarForClient(user, persistedS3Config);
  }

  const cacheKey = buildUserAvatarClientUrlCacheKey(user);
  const cached = avatarUrlCache.get(cacheKey);
  if (cached) return { ...user, ...cached };

  const resolved = await resolveUserAvatarForClient(user, persistedS3Config);
  avatarUrlCache.set(cacheKey, { avatar_url: resolved.avatar_url, driver_avatar_url: resolved.driver_avatar_url });

  return resolved;
};

export const createUser = async (
  username: string,
  public_key: string,
  avatar_url: string | null = null,
  avatar_mime_type: string | null = null,
  avatar_storage_provider: 'data_dir' | 's3' | null = null,
  avatar_storage_key: string | null = null,
  avatar_storage_name: string | null = null,
  status_emoji: string | null = null,
  status_text: string | null = null,
  id: string = crypto.randomUUID(),
  driverAvatar: {
    driver_avatar_url: string | null;
    driver_avatar_mime_type: string | null;
    driver_avatar_storage_provider: 'data_dir' | 's3' | null;
    driver_avatar_storage_key: string | null;
    driver_avatar_storage_name: string | null;
  } | null = null
): Promise<User> => {
  await dbRun(
    'INSERT INTO users (id, username, public_key, public_key_id, avatar_url, avatar_mime_type, avatar_storage_provider, avatar_storage_key, avatar_storage_name, status_emoji, status_text, driver_avatar_url, driver_avatar_mime_type, driver_avatar_storage_provider, driver_avatar_storage_key, driver_avatar_storage_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      username,
      public_key,
      keyId(public_key),
      avatar_url,
      avatar_mime_type,
      avatar_storage_provider,
      avatar_storage_key,
      avatar_storage_name,
      status_emoji,
      status_text,
      driverAvatar?.driver_avatar_url ?? null,
      driverAvatar?.driver_avatar_mime_type ?? null,
      driverAvatar?.driver_avatar_storage_provider ?? null,
      driverAvatar?.driver_avatar_storage_key ?? null,
      driverAvatar?.driver_avatar_storage_name ?? null
    ]
  );
  return (await dbGet<User>(`SELECT ${userColumns} FROM users WHERE id = ?`, [id]))!;
};

export const getUserById = async (id: string): Promise<User | undefined> => {
  return dbGet<User>(`SELECT ${userColumns} FROM users WHERE id = ?`, [id]);
};

export const getUserByUsername = async (username: string): Promise<User | undefined> => {
  return dbGet<User>(`SELECT ${userColumns} FROM users WHERE username = ?`, [username]);
};

export const getUserByPublicKey = async (publicKey: string): Promise<User | undefined> => {
  return dbGet<User>(`SELECT ${userColumns} FROM users WHERE public_key = ?`, [publicKey]);
};

export async function findPreviousIdentity(ids: string[]) {
  if (!ids.length) return;
  const rows = await dbAll<{ id: string; public_key: string; public_key_id: string }>(
    `SELECT id, public_key, public_key_id FROM users WHERE public_key_id IN (${ids.map(() => '?').join(',')})`, ids);
  const byId = new Map(rows.map(row => [row.public_key_id, row]));
  for (const id of ids) {
    const row = byId.get(id);
    if (row && keyId(row.public_key) === id) return row;
  }
}

export function rotateUserKey(id: string, oldKey: string, newKey: string, ip: string | null) {
  return dbGet<User>(`UPDATE OR IGNORE users SET public_key = ?, public_key_id = ?
    WHERE id = ? AND public_key = ? AND public_key_id = ?
      AND NOT EXISTS (SELECT 1 FROM ban_rules WHERE ${activeBan} AND (
        (blacklist_identity = 1 AND (target_user_id = ? OR target_public_key IN (?, ?)))
        OR (blacklist_ip = 1 AND target_ip = ?)))
    RETURNING ${userColumns}`, [newKey, keyId(newKey), id, oldKey, keyId(oldKey), id, oldKey, newKey, ip]);
}

export const getUsers = async (): Promise<User[]> => {
  return dbAll<User>(`SELECT ${userColumns} FROM users`);
};

export const getUsersWithLegacyDataUrlAvatars = async (): Promise<User[]> => {
  return dbAll<User>(
    `
      SELECT ${userColumns}
      FROM users
      WHERE LOWER(COALESCE(avatar_url, '')) LIKE 'data:%'
      ORDER BY created_at ASC, id ASC
    `
  );
};

/** Whether a person is admin. A bot with that role cannot run a server. */
export const hasAdminUser = async (): Promise<boolean> => {
  const legacyRow = await dbGet<{ id: string }>('SELECT id FROM users WHERE role = ? AND is_bot = 0 LIMIT 1', ['admin']);
  if (legacyRow) {
    return true;
  }

  const row = await dbGet<{ id: string }>(
    `
      SELECT usr.user_id AS id
      FROM user_server_roles usr
      INNER JOIN server_roles sr ON sr.id = usr.server_role_id
      INNER JOIN users u ON u.id = usr.user_id
      WHERE sr.key = 'admin' AND u.is_bot = 0
      LIMIT 1
    `
  );
  return !!row;
};

const builtInUsers = new Map<string, Promise<User>>();

/** Accounts of the server itself. Several members can need one at the same moment, but only one may be created. */
const getOrCreateBuiltInUser = (publicKey: string, username: string, role: string): Promise<User> => {
  const running = builtInUsers.get(publicKey);
  if (running) return running;
  const user = (async () => {
    const existing = await getUserByPublicKey(publicKey) ?? await createUser(username, publicKey, null);
    if (existing.role === role) return existing;
    await updateUserRole(existing.id, role);
    return (await getUserById(existing.id))!;
  })().finally(() => builtInUsers.delete(publicKey));
  builtInUsers.set(publicKey, user);
  return user;
};

export const getOrCreateSystemUser = () => getOrCreateBuiltInUser('__system__', 'System', 'system');
export const getOrCreateRssBotUser = () => getOrCreateBuiltInUser('__rss_bot__', 'RSS Bot', 'bot');
export const getOrCreateAutomodUser = () => getOrCreateBuiltInUser('__automod__', 'AutoMod', 'bot');
/** The author of everything that webhooks post. Which one it was, and its name, is in `message_origins`. */
export const getOrCreateWebhookUser = () => getOrCreateBuiltInUser('__webhook__', 'Webhook', 'system');

export const updateUserRole = async (id: string, role: string): Promise<void> => {
  await dbRun('UPDATE users SET role = ? WHERE id = ?', [role, id]);
  invalidateAccess();
};

export const updateUserLastIp = (id: string, ipAddress: string | null, publicKey: string) => {
  return dbGet<{ id: string }>('UPDATE users SET last_ip = ? WHERE id = ? AND public_key = ? RETURNING id', [ipAddress, id, publicKey]);
};

export const updateUserPresenceStatus = async (
  id: string,
  presenceStatus: 'online' | 'idle' | 'dnd' | 'invisible'
): Promise<void> => {
  await dbRun('UPDATE users SET presence_status = ? WHERE id = ?', [presenceStatus, id]);
  memberStateChanged.emit(id);
};

export const updateUserProfile = async (input: {
  id: string;
  expectedPublicKey?: string;
  username?: string;
  avatar_url?: string | null;
  avatar_mime_type?: string | null;
  avatar_storage_provider?: 'data_dir' | 's3' | null;
  avatar_storage_key?: string | null;
  avatar_storage_name?: string | null;
  driver_avatar_url?: string | null;
  driver_avatar_mime_type?: string | null;
  driver_avatar_storage_provider?: 'data_dir' | 's3' | null;
  driver_avatar_storage_key?: string | null;
  driver_avatar_storage_name?: string | null;
  status_emoji?: string | null;
  status_text?: string | null;
}): Promise<void> => {
  const assignments: string[] = [];
  const params: any[] = [];

  if (typeof input.username === 'string') {
    assignments.push('username = ?');
    params.push(input.username);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'avatar_url')) {
    assignments.push('avatar_url = ?');
    params.push(input.avatar_url ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'avatar_mime_type')) {
    assignments.push('avatar_mime_type = ?');
    params.push(input.avatar_mime_type ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'avatar_storage_provider')) {
    assignments.push('avatar_storage_provider = ?');
    params.push(input.avatar_storage_provider ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'avatar_storage_key')) {
    assignments.push('avatar_storage_key = ?');
    params.push(input.avatar_storage_key ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'avatar_storage_name')) {
    assignments.push('avatar_storage_name = ?');
    params.push(input.avatar_storage_name ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'driver_avatar_url')) {
    assignments.push('driver_avatar_url = ?');
    params.push(input.driver_avatar_url ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'driver_avatar_mime_type')) {
    assignments.push('driver_avatar_mime_type = ?');
    params.push(input.driver_avatar_mime_type ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'driver_avatar_storage_provider')) {
    assignments.push('driver_avatar_storage_provider = ?');
    params.push(input.driver_avatar_storage_provider ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'driver_avatar_storage_key')) {
    assignments.push('driver_avatar_storage_key = ?');
    params.push(input.driver_avatar_storage_key ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'driver_avatar_storage_name')) {
    assignments.push('driver_avatar_storage_name = ?');
    params.push(input.driver_avatar_storage_name ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'status_emoji')) {
    assignments.push('status_emoji = ?');
    params.push(input.status_emoji ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'status_text')) {
    assignments.push('status_text = ?');
    params.push(input.status_text ?? null);
  }

  if (assignments.length === 0) {
    return;
  }

  params.push(input.id);
  const guard = input.expectedPublicKey === undefined ? '' : ' AND public_key = ?';
  if (input.expectedPublicKey !== undefined) params.push(input.expectedPublicKey);
  await dbRun(`UPDATE users SET ${assignments.join(', ')} WHERE id = ?${guard}`, params);
};
