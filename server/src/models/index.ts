import { db, prisma, normalizeStoredServerRolePositions } from '../db';
import crypto from 'node:crypto';
import { sqlStore } from '../sql';
import { keyId } from '../authKeys';
import { type MessageWithUserAndEmbeds, withMessageEmbeds } from '../messages/embeds';
import { buildUserAvatarClientUrl } from '../storage/userAvatarStorage';
import { buildDriverAvatarClientUrl } from '../storage/driverAvatarStorage';
import type { S3StorageConfig } from '../storage/s3Storage';
import {
  ADMIN_ROLE_KEY,
  ALL_SERVER_PERMISSIONS,
  ALL_USERS_ROLE_KEY,
  getHighestRole,
  normalizeRoleKey,
  normalizeServerRolePermissions,
  serializeServerRolePermissions,
  type ServerPermission
} from '../permissions';

let persistedS3ConfigResolver: (() => Promise<S3StorageConfig | null>) | null = null;

export const registerPersistedS3ConfigResolver = (resolver: () => Promise<S3StorageConfig | null>) => {
  persistedS3ConfigResolver = resolver;
};

const getPersistedS3ConfigForMessageSerialization = async (): Promise<S3StorageConfig | null> => {
  if (!persistedS3ConfigResolver) {
    return null;
  }

  return persistedS3ConfigResolver();
};

export const dbAll = db.all;
export const dbGet = db.get;
export const dbRun = async (sql: string, params: unknown[] = []): Promise<void> => { await db.run(sql, params); };

// --- Servers ---
export interface Server {
  id: string;
  name: string;
  title: string;
  iconPath: string | null;
  updatedAt?: string | null;
  rulesChannelId?: string;
  welcomeChannelId?: string;
  storageType: 'data_dir' | 's3';
  storageLastError?: string | null;
  storageUpdatedAt?: string | null;
}

export interface ServerS3Config {
  provider: 'generic_s3' | 'cloudflare_r2';
  providerUrl: string | null;
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  prefix: string | null;
}

export interface ServerStorageSettings {
  serverId: string;
  storageType: 'data_dir' | 's3';
  s3: ServerS3Config | null;
  storageLastError: string | null;
  storageUpdatedAt: string | null;
  storageMigrationStatus: 'idle' | 'running' | 'failed';
  storageMigrationTarget: 'data_dir' | 's3' | null;
  storageMigrationTotal: number;
  storageMigrationDone: number;
  storageMigrationMessage: string | null;
  storageMigrationStartedAt: string | null;
  storageMigrationUpdatedAt: string | null;
}

export interface ServerRole {
  id: string;
  serverId: string;
  key: string;
  name: string;
  color: string | null;
  permissions: ServerPermission[];
  isDefault: boolean;
  isDeletable: boolean;
  position: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface UserWithServerRoles extends User {
  role_ids: string[];
  roles: ServerRole[];
}

const mapServerRow = (row: any): Server => ({
  id: row.id,
  name: row.name,
  title: row.title || row.name,
  iconPath: row.icon_path || null,
  updatedAt: row.updated_at || null,
  rulesChannelId: row.rules_channel_id,
  welcomeChannelId: row.welcome_channel_id,
  storageType: row.storage_type === 's3' ? 's3' : 'data_dir',
  storageLastError: row.storage_last_error || null,
  storageUpdatedAt: row.storage_updated_at || null
});

const mapServerStorageSettings = (row: any): ServerStorageSettings => ({
  serverId: row.id,
  storageType: row.storage_type === 's3' ? 's3' : 'data_dir',
  s3: row.s3_endpoint && row.s3_region && row.s3_bucket && row.s3_access_key && row.s3_secret_key
    ? {
      provider: row.storage_provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
      providerUrl: row.storage_provider_url || null,
      endpoint: row.s3_endpoint,
      region: row.s3_region,
      bucket: row.s3_bucket,
      accessKey: row.s3_access_key,
      secretKey: row.s3_secret_key,
      prefix: row.s3_prefix || null
    }
    : null,
  storageLastError: row.storage_last_error || null,
  storageUpdatedAt: row.storage_updated_at || null,
  storageMigrationStatus: row.storage_migration_status === 'running' || row.storage_migration_status === 'failed'
    ? row.storage_migration_status
    : 'idle',
  storageMigrationTarget: row.storage_migration_target === 's3' || row.storage_migration_target === 'data_dir'
    ? row.storage_migration_target
    : null,
  storageMigrationTotal: Number.isFinite(Number(row.storage_migration_total)) ? Number(row.storage_migration_total) : 0,
  storageMigrationDone: Number.isFinite(Number(row.storage_migration_done)) ? Number(row.storage_migration_done) : 0,
  storageMigrationMessage: row.storage_migration_message || null,
  storageMigrationStartedAt: row.storage_migration_started_at || null,
  storageMigrationUpdatedAt: row.storage_migration_updated_at || null
});

const mapServerRoleRow = (row: any): ServerRole => {
  const key = normalizeRoleKey(row.key);
  return {
    id: row.id,
    serverId: row.server_id,
    key,
    name: row.name,
    color: row.color || null,
    permissions: normalizeServerRolePermissions(key, row.permissions, { fallbackToLegacy: true }),
    isDefault: Boolean(row.is_default),
    isDeletable: Boolean(row.is_deletable),
    position: Number.isFinite(Number(row.position)) ? Number(row.position) : 0,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
};

export const getServer = async (): Promise<Server | undefined> => {
  const row = await dbGet<any>('SELECT * FROM servers LIMIT 1');
  if (!row) return undefined;
  return mapServerRow(row);
};

export const createServer = async (name: string, welcomeChannelId?: string): Promise<Server> => {
  const id = crypto.randomUUID();
  await dbRun('INSERT INTO servers (id, name, title, welcome_channel_id) VALUES (?, ?, ?, ?)', [id, name, name, welcomeChannelId]);
  await ensureDefaultRolesForServer(id);
  const row = await dbGet<any>('SELECT * FROM servers WHERE id = ?', [id]);
  return mapServerRow(row);
};

const seedDefaultRoles = async (serverId: string): Promise<void> => {
  await dbRun(
    `
      INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
      SELECT ?, ?, ?, 'User', NULL, 1, 0, ?, 0
      WHERE NOT EXISTS (
        SELECT 1 FROM server_roles WHERE server_id = ? AND key = ?
      )
    `,
    [crypto.randomUUID(), serverId, ALL_USERS_ROLE_KEY, JSON.stringify([]), serverId, ALL_USERS_ROLE_KEY]
  );

  await dbRun(
    `
      INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
      SELECT ?, ?, ?, 'Admin', '#c41717', 1, 0, ?, 1
      WHERE NOT EXISTS (
        SELECT 1 FROM server_roles WHERE server_id = ? AND key = ?
      )
    `,
    [crypto.randomUUID(), serverId, ADMIN_ROLE_KEY, JSON.stringify(ALL_SERVER_PERMISSIONS), serverId, ADMIN_ROLE_KEY]
  );

  await dbRun(
    `
      UPDATE server_roles
      SET
        name = CASE
          WHEN key = ? THEN 'User'
          WHEN key = ? THEN 'Admin'
          ELSE name
        END,
        color = CASE
          WHEN key = ? THEN '#c41717'
          ELSE color
        END,
        is_default = CASE WHEN key IN (?, ?) THEN 1 ELSE is_default END,
        is_deletable = CASE WHEN key IN (?, ?) THEN 0 ELSE is_deletable END,
        permissions = CASE
          WHEN key = ? THEN ?
          WHEN key = ? THEN ?
          ELSE COALESCE(NULLIF(permissions, ''), ?)
        END,
        updated_at = CURRENT_TIMESTAMP
      WHERE server_id = ? AND key IN (?, ?)
    `,
    [
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY,
      ALL_USERS_ROLE_KEY,
      JSON.stringify([]),
      ADMIN_ROLE_KEY,
      JSON.stringify(ALL_SERVER_PERMISSIONS),
      JSON.stringify([]),
      serverId,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY
    ]
  );

  await normalizeStoredServerRolePositions(serverId);
};

const seededRoles = new Map<string, Promise<void>>();

/** Seeds the built-in roles once per process. Reads must not write: every login and permission check gets here. */
const ensureDefaultRolesForServer = (serverId: string): Promise<void> => {
  let seeded = seededRoles.get(serverId);
  if (!seeded) {
    seeded = seedDefaultRoles(serverId).catch((error) => {
      seededRoles.delete(serverId);
      throw error;
    });
    seededRoles.set(serverId, seeded);
  }
  return seeded;
};

export const getServerRoles = async (serverId: string): Promise<ServerRole[]> => {
  await ensureDefaultRolesForServer(serverId);
  const rows = await dbAll<any>(
    'SELECT * FROM server_roles WHERE server_id = ? ORDER BY position ASC, name COLLATE NOCASE ASC',
    [serverId]
  );
  return rows.map(mapServerRoleRow);
};

const getNextServerRolePosition = async (serverId: string): Promise<number> => {
  const row = await dbGet<{ maxPosition: number | null }>(
    `
      SELECT MAX(position) AS maxPosition
      FROM server_roles
      WHERE server_id = ? AND key NOT IN (?, ?)
    `,
    [serverId, ALL_USERS_ROLE_KEY, ADMIN_ROLE_KEY]
  );

  const maxPosition = Number(row?.maxPosition ?? 0);
  return Math.max(1, Number.isFinite(maxPosition) ? maxPosition + 1 : 1);
};

export const createServerRole = async (input: {
  serverId: string;
  name: string;
  color: string | null;
  permissions?: ServerPermission[] | string[] | null;
  position?: number | null;
}): Promise<ServerRole> => {
  await ensureDefaultRolesForServer(input.serverId);
  const id = crypto.randomUUID();
  const key = `custom_${id.replace(/-/g, '')}`;
  const requestedPosition = Number(input.position);
  const position = Number.isInteger(requestedPosition) && requestedPosition > 0
    ? requestedPosition
    : await getNextServerRolePosition(input.serverId);

  await dbRun(
    `
      INSERT INTO server_roles (id, server_id, key, name, color, is_default, is_deletable, permissions, position)
      VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?)
    `,
    [
      id,
      input.serverId,
      key,
      input.name,
      input.color,
      serializeServerRolePermissions(key, input.permissions || []),
      position
    ]
  );

  await normalizeStoredServerRolePositions(input.serverId);
  const created = await getServerRoleById(input.serverId, id);
  if (!created) {
    throw new Error('Role not found');
  }
  return created;
};

/** Roles per user id, in two queries however many users are asked for. */
const getRolesForUsers = async (
  serverId: string,
  users: Array<{ id: string; role?: string | null }>
): Promise<Map<string, ServerRole[]>> => {
  const serverRoles = await getServerRoles(serverId);
  const single = users.length === 1 ? users[0].id : null;
  const rows = await dbAll<{ user_id: string; server_role_id: string }>(
    `SELECT user_id, server_role_id FROM user_server_roles${single ? ' WHERE user_id = ?' : ''}`,
    single ? [single] : []
  );
  const assigned = new Map<string, Set<string>>();
  for (const row of rows) {
    const roleIds = assigned.get(row.user_id);
    if (roleIds) roleIds.add(row.server_role_id);
    else assigned.set(row.user_id, new Set([row.server_role_id]));
  }

  return new Map(users.map((user) => {
    const roleIds = assigned.get(user.id);
    const roles = serverRoles.filter((role) => roleIds?.has(role.id));
    if (roles.length > 0) return [user.id, roles];
    const legacyKey = normalizeRoleKey(user.role || '');
    return [user.id, serverRoles.filter((role) => (
      role.key === ALL_USERS_ROLE_KEY || (legacyKey !== 'user' && role.key === legacyKey)
    ))];
  }));
};

export const getUserServerRoles = async (serverId: string, userId: string, legacyRole?: string | null): Promise<ServerRole[]> => (
  (await getRolesForUsers(serverId, [{ id: userId, role: legacyRole }])).get(userId)!
);

export const setUserServerRoles = async (serverId: string, userId: string, roleIds: string[]): Promise<ServerRole[]> => {
  await ensureDefaultRolesForServer(serverId);
  const availableRoles = await getServerRoles(serverId);
  const roleById = new Map(availableRoles.map((role) => [role.id, role]));
  const normalizedRoleIds = Array.from(new Set(roleIds.filter((roleId) => roleById.has(roleId))));
  const defaultRoleIds = availableRoles.filter((role) => role.key === ALL_USERS_ROLE_KEY).map((role) => role.id);
  const finalRoleIds = Array.from(new Set([...defaultRoleIds, ...normalizedRoleIds]));

  await prisma.$transaction(async tx => {
    await tx.user_server_roles.deleteMany({ where: { user_id: userId, server_roles: { server_id: serverId } } });
    await tx.user_server_roles.createMany({
      data: finalRoleIds.map(server_role_id => ({ user_id: userId, server_role_id }))
    });

    const adminAssigned = finalRoleIds.some((roleId) => roleById.get(roleId)?.key === ADMIN_ROLE_KEY);
    await tx.users.updateMany({ where: { id: userId }, data: { role: adminAssigned ? 'admin' : 'user' } });
  });

  return getUserServerRoles(serverId, userId);
};

export const hydrateUsersWithServerRoles = async (serverId: string, users: User[]): Promise<UserWithServerRoles[]> => {
  const rolesByUser = await getRolesForUsers(serverId, users);
  return users.map((user) => {
    const roles = rolesByUser.get(user.id)!;
    const highestRole = getHighestRole(roles.filter((entry) => entry.key !== ALL_USERS_ROLE_KEY));
    return {
      ...user,
      role: highestRole?.key || roles.find((entry) => entry.key === ALL_USERS_ROLE_KEY)?.key || user.role || 'user',
      role_ids: roles.map((role) => role.id),
      roles
    };
  });
};

export const hydrateUserWithServerRoles = async (serverId: string, user: User): Promise<UserWithServerRoles> => (
  (await hydrateUsersWithServerRoles(serverId, [user]))[0]
);

export const userHasServerRoleKey = async (serverId: string, user: User | undefined, roleKeys: string[]): Promise<boolean> => {
  if (!user) {
    return false;
  }

  const normalizedRoleKeys = new Set(roleKeys.map(normalizeRoleKey).filter(Boolean));
  if (normalizedRoleKeys.has(normalizeRoleKey(user.role))) {
    return true;
  }

  const roles = await getUserServerRoles(serverId, user.id, user.role);
  return roles.some((role) => normalizedRoleKeys.has(role.key));
};

export const getServerRoleById = async (serverId: string, roleId: string): Promise<ServerRole | undefined> => {
  await ensureDefaultRolesForServer(serverId);
  const row = await dbGet<any>('SELECT * FROM server_roles WHERE server_id = ? AND id = ?', [serverId, roleId]);
  return row ? mapServerRoleRow(row) : undefined;
};

export const updateServerRole = async (input: {
  serverId: string;
  roleId: string;
  name: string;
  color: string | null;
  permissions?: ServerPermission[] | string[] | null;
}): Promise<ServerRole> => {
  await ensureDefaultRolesForServer(input.serverId);
  const existing = await getServerRoleById(input.serverId, input.roleId);
  if (!existing) {
    throw new Error('Role not found');
  }

  await dbRun(
    `
      UPDATE server_roles
      SET name = ?, color = ?, permissions = ?, updated_at = CURRENT_TIMESTAMP
      WHERE server_id = ? AND id = ?
    `,
    [
      input.name,
      input.color,
      serializeServerRolePermissions(existing.key, input.permissions ?? existing.permissions),
      input.serverId,
      input.roleId
    ]
  );

  // Editing a built-in role must not change its fixed name or permissions.
  await seedDefaultRoles(input.serverId);
  const updated = await getServerRoleById(input.serverId, input.roleId);
  if (!updated) {
    throw new Error('Role not found');
  }

  return updated;
};

export const deleteServerRole = async (serverId: string, roleId: string): Promise<void> => {
  await ensureDefaultRolesForServer(serverId);
  const role = await getServerRoleById(serverId, roleId);
  if (!role) {
    throw new Error('Role not found');
  }
  if (!role.isDeletable || role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
    throw new Error('Role cannot be deleted');
  }

  await prisma.$transaction(async tx => {
    await tx.user_server_roles.deleteMany({ where: { server_role_id: roleId } });
    await tx.server_roles.deleteMany({ where: { server_id: serverId, id: roleId } });
  });

  await normalizeStoredServerRolePositions(serverId);
};

export const reorderServerRoles = async (
  serverId: string,
  updates: Array<{ roleId: string; position: number }>
): Promise<ServerRole[]> => {
  await ensureDefaultRolesForServer(serverId);
  if (!updates.length) {
    return getServerRoles(serverId);
  }

  const roles = await getServerRoles(serverId);
  const roleById = new Map(roles.map((role) => [role.id, role]));
  const seenRoleIds = new Set<string>();

  await prisma.$transaction(async tx => {
    for (const update of updates) {
      const role = roleById.get(update.roleId);
      if (!role) {
        throw new Error('Role not found');
      }
      if (role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
        continue;
      }

      const normalizedPosition = Math.max(1, Math.floor(Number(update.position)));
      if (!Number.isFinite(normalizedPosition) || seenRoleIds.has(role.id)) {
        throw new Error('Invalid role reorder payload');
      }

      await tx.$executeRaw`UPDATE server_roles SET position = ${normalizedPosition}, updated_at = CURRENT_TIMESTAMP
        WHERE server_id = ${serverId} AND id = ${role.id}`;
      seenRoleIds.add(role.id);
    }
  });

  await normalizeStoredServerRolePositions(serverId);
  return getServerRoles(serverId);
};

export const updateServerSettings = async (
  id: string,
  title: string,
  rulesChannelId: string | null,
  welcomeChannelId: string | null,
  iconPath?: string | null
): Promise<void> => {
  if (typeof iconPath === 'undefined') {
    await dbRun('UPDATE servers SET title = ?, rules_channel_id = ?, welcome_channel_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [title, rulesChannelId, welcomeChannelId, id]);
    return;
  }

  await dbRun(
    'UPDATE servers SET title = ?, rules_channel_id = ?, welcome_channel_id = ?, icon_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [title, rulesChannelId, welcomeChannelId, iconPath, id]
  );
};

export const getServerStorageSettings = async (): Promise<ServerStorageSettings | undefined> => {
  const row = await dbGet<any>('SELECT * FROM servers LIMIT 1');
  if (!row) return undefined;
  return mapServerStorageSettings(row);
};

export const updateServerStorageSettings = async (input: {
  serverId: string;
  storageType: 'data_dir' | 's3';
  storageProvider: 'generic_s3' | 'cloudflare_r2';
  storageProviderUrl: string | null;
  s3Endpoint: string | null;
  s3Region: string | null;
  s3Bucket: string | null;
  s3AccessKey: string | null;
  s3SecretKey: string | null;
  s3Prefix: string | null;
  storageLastError: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE servers
      SET
        storage_type = ?,
        storage_provider = ?,
        storage_provider_url = ?,
        s3_endpoint = ?,
        s3_region = ?,
        s3_bucket = ?,
        s3_access_key = ?,
        s3_secret_key = ?,
        s3_prefix = ?,
        storage_last_error = ?,
        storage_updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [
      input.storageType,
      input.storageProvider,
      input.storageProviderUrl,
      input.s3Endpoint,
      input.s3Region,
      input.s3Bucket,
      input.s3AccessKey,
      input.s3SecretKey,
      input.s3Prefix,
      input.storageLastError,
      input.serverId
    ]
  );
};

export const updateServerStorageLastError = async (input: {
  serverId: string;
  storageLastError: string | null;
}): Promise<void> => {
  await dbRun(
    'UPDATE servers SET storage_last_error = ?, storage_updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [input.storageLastError, input.serverId]
  );
};

export const updateServerStorageMigrationState = async (input: {
  serverId: string;
  status: 'idle' | 'running' | 'failed';
  target: 'data_dir' | 's3' | null;
  total: number;
  done: number;
  message: string | null;
  startedAt: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE servers
      SET
        storage_migration_status = ?,
        storage_migration_target = ?,
        storage_migration_total = ?,
        storage_migration_done = ?,
        storage_migration_message = ?,
        storage_migration_started_at = ?,
        storage_migration_updated_at = CURRENT_TIMESTAMP,
        storage_updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [
      input.status,
      input.target,
      Math.max(0, Math.floor(input.total)),
      Math.max(0, Math.floor(input.done)),
      input.message,
      input.startedAt,
      input.serverId
    ]
  );
};

// --- Users ---
export interface User {
  id: string;
  username: string;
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
  created_at: string;
}

// Without last_ip: user rows are sent to every member, addresses are for moderators only.
const userColumns = `id, username, public_key, public_key_id, avatar_url, avatar_mime_type, avatar_storage_provider,
  avatar_storage_key, avatar_storage_name, driver_avatar_url, driver_avatar_mime_type, driver_avatar_storage_provider,
  driver_avatar_storage_key, driver_avatar_storage_name, status_emoji, status_text, presence_status, role, created_at`;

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

type UserAvatarClientUrlCache = Map<string, Pick<User, 'avatar_url' | 'driver_avatar_url'>>;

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

const resolveUserAvatarForClientWithCache = async (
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
      AND NOT EXISTS (SELECT 1 FROM ban_rules WHERE active = 1 AND (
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

export const hasAdminUser = async (): Promise<boolean> => {
  const legacyRow = await dbGet<{ id: string }>('SELECT id FROM users WHERE role = ? LIMIT 1', ['admin']);
  if (legacyRow) {
    return true;
  }

  const row = await dbGet<{ id: string }>(
    `
      SELECT usr.user_id AS id
      FROM user_server_roles usr
      INNER JOIN server_roles sr ON sr.id = usr.server_role_id
      WHERE sr.key = 'admin'
      LIMIT 1
    `
  );
  return !!row;
};

export const getOrCreateSystemUser = async (): Promise<User> => {
  const systemPublicKey = '__system__';
  const existing = await getUserByPublicKey(systemPublicKey);
  if (existing) {
    if (existing.role !== 'system') {
      await updateUserRole(existing.id, 'system');
      return (await getUserById(existing.id))!;
    }
    return existing;
  }

  const systemUser = await createUser('System', systemPublicKey, null);
  await updateUserRole(systemUser.id, 'system');
  return (await getUserById(systemUser.id))!;
};

export const getOrCreateRssBotUser = async (): Promise<User> => {
  const rssBotPublicKey = '__rss_bot__';
  const existing = await getUserByPublicKey(rssBotPublicKey);
  if (existing) {
    if (existing.role !== 'bot') {
      await updateUserRole(existing.id, 'bot');
      return (await getUserById(existing.id))!;
    }
    return existing;
  }

  const rssBotUser = await createUser('RSS Bot', rssBotPublicKey, null);
  await updateUserRole(rssBotUser.id, 'bot');
  return (await getUserById(rssBotUser.id))!;
};

export const updateUserRole = async (id: string, role: string): Promise<void> => {
  await dbRun('UPDATE users SET role = ? WHERE id = ?', [role, id]);
};

export const updateUserLastIp = (id: string, ipAddress: string | null, publicKey: string) => {
  return dbGet<{ id: string }>('UPDATE users SET last_ip = ? WHERE id = ? AND public_key = ? RETURNING id', [ipAddress, id, publicKey]);
};

export const updateUserPresenceStatus = async (
  id: string,
  presenceStatus: 'online' | 'idle' | 'dnd' | 'invisible'
): Promise<void> => {
  await dbRun('UPDATE users SET presence_status = ? WHERE id = ?', [presenceStatus, id]);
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

// --- Categories ---
export interface Category {
  id: string;
  name: string;
  position: number;
}

export const createCategory = async (name: string, position: number = 0): Promise<Category> => {
  return prisma.categories.create({ data: { id: crypto.randomUUID(), name, position } });
};

export const getCategories = async (): Promise<Category[]> => {
  return prisma.categories.findMany({ orderBy: { position: 'asc' } });
};

export const reorderCategories = async (
  updates: Array<{ id: string; position: number }>
): Promise<void> => {
  if (!updates.length) {
    return;
  }

  await prisma.$transaction(async tx => {
    for (const update of updates) {
      await tx.categories.updateMany({ where: { id: update.id }, data: { position: update.position } });
    }
  });
};

export const deleteCategory = async (id: string): Promise<void> => {
  await prisma.categories.deleteMany({ where: { id } });
};

export const categoryHasChannels = async (id: string): Promise<boolean> => {
  return (await prisma.channels.count({ where: { category_id: id } })) > 0;
};

// --- Channels ---
export interface Channel {
  id: string;
  category_id: string | null;
  name: string;
  type: 'text' | 'voice' | 'rss' | 'folder' | 'drive';
  position: number;
  feed_url: string | null;
}

export const createChannel = async (
  category_id: string | null,
  name: string,
  type: Channel['type'],
  position: number = 0,
  feedUrl: string | null = null
): Promise<Channel> => {
  return prisma.channels.create({ data: { id: crypto.randomUUID(), category_id, name, type, position, feed_url: feedUrl } }) as Promise<Channel>;
};

export const getNextChannelPosition = async (categoryId: string | null): Promise<number> => {
  const { _max } = await prisma.channels.aggregate({ where: { category_id: categoryId }, _max: { position: true } });
  return (_max.position ?? -1) + 1;
};

export const getChannels = async (): Promise<Channel[]> => {
  return dbAll<Channel>('SELECT * FROM channels ORDER BY COALESCE(category_id, id) ASC, position ASC, name COLLATE NOCASE ASC');
};

export const getChannelById = async (id: string): Promise<Channel | undefined> => {
  return (await prisma.channels.findUnique({ where: { id } }) as Channel | null) ?? undefined;
};

export const getRssChannels = async (): Promise<Channel[]> => {
  return dbAll<Channel>(
    "SELECT * FROM channels WHERE type = 'rss' AND feed_url IS NOT NULL AND TRIM(feed_url) != '' ORDER BY position ASC"
  );
};

/** Returns the records of all files the channel had, whose files the caller removes. */
export const deleteChannel = async (id: string) => {
  const attachments = await deleteMessagesWhere('channel_id = ?', [id]);
  const files = await getFolderChannelFiles(id);
  await prisma.$transaction([
    prisma.rss_channel_items.deleteMany({ where: { channel_id: id } }),
    prisma.folder_channel_files.deleteMany({ where: { channel_id: id } }),
    prisma.channel_read_states.deleteMany({ where: { channel_id: id } }),
    prisma.channels.deleteMany({ where: { id } })
  ]);
  return [...attachments, ...files];
};

export const reorderChannels = async (
  updates: Array<{ id: string; category_id: string | null; position: number }>
): Promise<void> => {
  if (!updates.length) {
    return;
  }

  await prisma.$transaction(async tx => {
    for (const update of updates) {
      await tx.channels.updateMany({
        where: { id: update.id }, data: { category_id: update.category_id, position: update.position }
      });
    }
  });
};

export interface FolderChannelFile {
  id: string;
  channel_id: string;
  original_name: string;
  storage_name: string;
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  mime_type: string | null;
  size_bytes: number;
  uploader_user_id: string;
  migrated_to_s3_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FolderChannelFileWithUploader extends FolderChannelFile {
  uploader_username: string;
}

export const createFolderChannelFile = async (input: {
  channelId: string;
  originalName: string;
  storageName: string;
  storageProvider?: 'data_dir' | 's3';
  storageKey?: string | null;
  mimeType?: string | null;
  sizeBytes: number;
  uploaderUserId: string;
}): Promise<FolderChannelFile> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO folder_channel_files (
        id,
        channel_id,
        original_name,
        storage_name,
        storage_provider,
        storage_key,
        mime_type,
        size_bytes,
        uploader_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      id,
      input.channelId,
      input.originalName,
      input.storageName,
      input.storageProvider || 'data_dir',
      input.storageKey || null,
      input.mimeType || null,
      input.sizeBytes,
      input.uploaderUserId
    ]
  );

  return (await getFolderChannelFileById(id))!;
};

export const getFolderChannelFiles = async (channelId: string): Promise<FolderChannelFileWithUploader[]> => {
  return await dbAll<FolderChannelFileWithUploader>(
    `
      SELECT
        f.*,
        u.username AS uploader_username
      FROM folder_channel_files f
      INNER JOIN users u ON u.id = f.uploader_user_id
      WHERE f.channel_id = ?
      ORDER BY f.created_at DESC, f.rowid DESC
    `,
    [channelId]
  );
};

export const getFolderChannelFileById = async (fileId: string): Promise<FolderChannelFile | undefined> => {
  return await dbGet<FolderChannelFile>('SELECT * FROM folder_channel_files WHERE id = ?', [fileId]);
};

export const getAllFolderChannelFiles = async (): Promise<FolderChannelFile[]> => {
  return await dbAll<FolderChannelFile>('SELECT * FROM folder_channel_files ORDER BY created_at ASC, id ASC');
};

export const deleteFolderChannelFileById = async (fileId: string): Promise<void> => {
  await dbRun('DELETE FROM folder_channel_files WHERE id = ?', [fileId]);
};

export const updateFolderChannelFileStorage = async (input: {
  fileId: string;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
  migratedToS3At: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE folder_channel_files
      SET storage_provider = ?,
          storage_key = ?,
          migrated_to_s3_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [input.storageProvider, input.storageKey, input.migratedToS3At, input.fileId]
  );
};

// --- Messages ---
export interface Message {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  reply_to_message_id?: string | null;
  attachments?: MessageAttachment[];
  reactions: MessageReaction[];
}

export interface MessageReaction {
  emoji: string;
  count: number;
  user_ids: string[];
}

export interface MessageReplyReference {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  created_at: string;
  user: User;
  attachments?: MessageAttachment[];
}

export interface MessageAttachment {
  id: string;
  message_id: string;
  original_name: string;
  storage_name: string;
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  mime_type: string | null;
  size_bytes: number;
  created_at: string;
}

export interface MessageAttachmentWithChannel extends MessageAttachment {
  channel_id: string;
}

export interface MessageWithUser extends Message {
  user: User;
}

export interface MessageWithUserAndEmbedData extends MessageWithUser {
  embeds: MessageWithUserAndEmbeds['embeds'];
}

// Timestamps only have seconds, so messages of the same second are told apart by rowid (insertion order).
const latestMessage = (column: string, channel: string) =>
  `(SELECT ${column} FROM messages WHERE channel_id = ${channel} ORDER BY created_at DESC, rowid DESC LIMIT 1)`;

export interface MessagePageCursor {
  createdAt: string;
  id: string;
}

export interface MessagePage {
  messages: MessageWithUserAndEmbedData[];
  hasMore: boolean;
}

export interface MessageWithUserAndAttachmentData extends MessageWithUserAndEmbedData {
  attachments?: MessageAttachment[];
  reply_to_message?: MessageReplyReference | null;
}

const enrichMessagesWithReactions = async <T extends { id: string }>(messages: T[]): Promise<Array<T & { reactions: MessageReaction[] }>> => {
  const reactionMap = await getMessageReactions(messages.map((message) => message.id));
  return messages.map((message) => ({
    ...message,
    reactions: reactionMap[message.id] || []
  }));
};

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
}

export type ModerationActionType = 'kick' | 'ban';
export type MessageDeleteMode = 'none' | 'hours' | 'all';

export interface ModerationAction {
  id: string;
  target_user_id: string;
  moderator_user_id: string;
  action_type: ModerationActionType;
  reason: string | null;
  delete_mode: MessageDeleteMode;
  delete_hours: number | null;
  blacklist_identity: number;
  blacklist_ip: number;
  target_ip: string | null;
  enforced: number;
  created_at: string;
  enforced_at: string | null;
}

export interface BanRule {
  id: string;
  target_user_id: string | null;
  target_public_key: string | null;
  target_ip: string | null;
  blacklist_identity: number;
  blacklist_ip: number;
  reason: string | null;
  moderator_user_id: string;
  active: number;
  created_at: string;
  revoked_at: string | null;
}

export const createMessage = async (channel_id: string, user_id: string, content: string, replyToMessageId: string | null = null): Promise<Message> => {
  const id = crypto.randomUUID();
  await dbRun('INSERT INTO messages (id, channel_id, user_id, content, reply_to_message_id) VALUES (?, ?, ?, ?, ?)', [id, channel_id, user_id, content, replyToMessageId]);
  const message = (await dbGet<Omit<Message, 'reactions'>>('SELECT * FROM messages WHERE id = ?', [id]))!;
  return {
    ...message,
    reactions: []
  };
};

export const getMessageReactions = async (messageIds: string[]): Promise<Record<string, MessageReaction[]>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await dbAll<{ message_id: string; emoji: string; user_id: string }>(
    `
      SELECT message_id, emoji, user_id
      FROM message_reactions
      WHERE message_id IN (${placeholders})
      ORDER BY message_id ASC, emoji ASC, created_at ASC, user_id ASC
    `,
    messageIds
  );

  const reactionMap: Record<string, Map<string, string[]>> = {};
  for (const row of rows) {
    if (!reactionMap[row.message_id]) {
      reactionMap[row.message_id] = new Map<string, string[]>();
    }
    const byEmoji = reactionMap[row.message_id]!;
    const users = byEmoji.get(row.emoji) || [];
    users.push(row.user_id);
    byEmoji.set(row.emoji, users);
  }

  return messageIds.reduce<Record<string, MessageReaction[]>>((acc, messageId) => {
    const byEmoji = reactionMap[messageId];
    acc[messageId] = byEmoji
      ? Array.from(byEmoji.entries()).map(([emoji, user_ids]) => ({
          emoji,
          count: user_ids.length,
          user_ids
        }))
      : [];
    return acc;
  }, {});
};

export const getMessageReactionSummary = async (messageId: string): Promise<MessageReaction[]> => {
  const reactions = await getMessageReactions([messageId]);
  return reactions[messageId] || [];
};

export const toggleMessageReaction = async (messageId: string, userId: string, emoji: string): Promise<MessageReaction[]> => {
  const normalizedEmoji = emoji.trim();
  if (!normalizedEmoji) {
    throw new Error('Emoji is required');
  }

  const existing = await dbGet<{ message_id: string }>(
    'SELECT message_id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
    [messageId, userId, normalizedEmoji]
  );

  if (existing) {
    await dbRun('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [messageId, userId, normalizedEmoji]);
  } else {
    await dbRun('INSERT INTO message_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)', [messageId, userId, normalizedEmoji]);
  }

  return getMessageReactionSummary(messageId);
};

export const getMessageReplyReferences = async (
  messageIds: string[],
  avatarUrlCache: UserAvatarClientUrlCache | null = null
): Promise<Record<string, MessageReplyReference | null>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await dbAll<any>(
    `
      SELECT
        m.id AS message_id,
        r.id AS reply_id,
        r.channel_id AS reply_channel_id,
        r.user_id AS reply_user_id,
        r.content AS reply_content,
        r.created_at AS reply_created_at,
        u.id AS reply_user_join_id,
        u.username AS reply_username,
        u.avatar_url AS reply_avatar_url,
        u.avatar_mime_type AS reply_avatar_mime_type,
        u.avatar_storage_provider AS reply_avatar_storage_provider,
        u.avatar_storage_key AS reply_avatar_storage_key,
        u.avatar_storage_name AS reply_avatar_storage_name,
        u.public_key AS reply_public_key,
        u.presence_status AS reply_presence_status,
        u.role AS reply_role,
        u.created_at AS reply_user_created_at
      FROM messages m
      LEFT JOIN messages r ON r.id = m.reply_to_message_id
      LEFT JOIN users u ON u.id = r.user_id
      WHERE m.id IN (${placeholders})
    `,
    messageIds
  );

  const replyIds = rows
    .map((row) => row.reply_id as string | null)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const attachmentMap = await getMessageAttachments(replyIds);
  const persistedS3Config = await getPersistedS3ConfigForMessageSerialization();

  const entries = await Promise.all(rows.map(async (row) => {
    if (!row.reply_id || !row.reply_user_join_id) {
      return [row.message_id, null] as const;
    }

    const resolvedReplyUser = await resolveUserAvatarForClientWithCache({
      id: row.reply_user_join_id,
      username: row.reply_username,
      avatar_url: row.reply_avatar_url,
      avatar_mime_type: row.reply_avatar_mime_type ?? null,
      avatar_storage_provider: row.reply_avatar_storage_provider === 's3' || row.reply_avatar_storage_provider === 'data_dir' ? row.reply_avatar_storage_provider : null,
      avatar_storage_key: row.reply_avatar_storage_key ?? null,
      avatar_storage_name: row.reply_avatar_storage_name ?? null,
      driver_avatar_url: null,
      driver_avatar_mime_type: null,
      driver_avatar_storage_provider: null,
      driver_avatar_storage_key: null,
      driver_avatar_storage_name: null,
      status_emoji: null,
      status_text: null,
      public_key: row.reply_public_key,
      presence_status: row.reply_presence_status ?? 'offline',
      role: row.reply_role,
      created_at: row.reply_user_created_at
    }, persistedS3Config, avatarUrlCache);

    return [row.message_id, {
      id: row.reply_id,
      channel_id: row.reply_channel_id,
      user_id: row.reply_user_id,
      content: row.reply_content,
      created_at: row.reply_created_at,
      user: resolvedReplyUser,
      attachments: attachmentMap[row.reply_id] || []
    }] as const;
  }));

  return Object.fromEntries(entries);
};

export const createMessageAttachment = async (input: {
  messageId: string;
  originalName: string;
  storageName: string;
  storageProvider?: 'data_dir' | 's3';
  storageKey?: string | null;
  mimeType?: string | null;
  sizeBytes: number;
}): Promise<MessageAttachment> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO message_attachments (
        id,
        message_id,
        original_name,
        storage_name,
        storage_provider,
        storage_key,
        mime_type,
        size_bytes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      id,
      input.messageId,
      input.originalName,
      input.storageName,
      input.storageProvider || 'data_dir',
      input.storageKey || null,
      input.mimeType || null,
      input.sizeBytes
    ]
  );
  return (await dbGet<MessageAttachment>('SELECT * FROM message_attachments WHERE id = ?', [id]))!;
};

export const getMessageAttachments = async (messageIds: string[]): Promise<Record<string, MessageAttachment[]>> => {
  if (messageIds.length === 0) {
    return {};
  }

  const placeholders = messageIds.map(() => '?').join(', ');
  let rows: MessageAttachment[];
  rows = await dbAll<MessageAttachment>(
    `SELECT * FROM message_attachments WHERE message_id IN (${placeholders}) ORDER BY created_at ASC, rowid ASC`,
    messageIds
  );

  return rows.reduce<Record<string, MessageAttachment[]>>((acc, row) => {
    if (!acc[row.message_id]) {
      acc[row.message_id] = [];
    }
    acc[row.message_id]!.push(row);
    return acc;
  }, {});
};

export const getAllMessageAttachments = async (): Promise<MessageAttachmentWithChannel[]> => {
  return await dbAll<MessageAttachmentWithChannel>(
    `
      SELECT a.*, m.channel_id
      FROM message_attachments a
      INNER JOIN messages m ON m.id = a.message_id
      ORDER BY a.created_at ASC, a.id ASC
    `
  );
};

export const getMessageById = async (id: string): Promise<Message | undefined> => {
  const message = await dbGet<Omit<Message, 'reactions'>>('SELECT * FROM messages WHERE id = ?', [id]);
  if (!message) return undefined;
  const [enrichedMessage] = await enrichMessagesWithReactions([message]);
  return enrichedMessage;
};

export const deleteMessageAttachmentById = async (id: string): Promise<void> => {
  await dbRun('DELETE FROM message_attachments WHERE id = ?', [id]);
};

export const updateMessageAttachmentStorage = async (input: {
  attachmentId: string;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE message_attachments
      SET storage_provider = ?,
          storage_key = ?
      WHERE id = ?
    `,
    [input.storageProvider, input.storageKey, input.attachmentId]
  );
};

/** Deletes messages with their reactions and attachments. Returns the attachments, whose files the caller removes. */
const deleteMessagesWhere = async (where: string, params: string[]) => prisma.$transaction(async tx => {
  const store = sqlStore(tx);
  const selected = `SELECT id FROM messages WHERE ${where}`;
  const attachments = await store.all<MessageAttachment & { channel_id: string }>(`SELECT a.*, m.channel_id FROM message_attachments a
    JOIN messages m ON m.id = a.message_id WHERE m.id IN (${selected})`, params);
  await store.run(`DELETE FROM message_attachments WHERE message_id IN (${selected})`, params);
  await store.run(`DELETE FROM message_reactions WHERE message_id IN (${selected})`, params);
  await store.run(`DELETE FROM messages WHERE ${where}`, params);
  return attachments;
});

export const deleteMessageById = (id: string) => deleteMessagesWhere('id = ?', [id]);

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
};

export const getChannelUnreadStatesForUser = async (userId: string): Promise<ChannelUnreadState[]> => {
  await ensureChannelReadStatesForUser(userId);

  return dbAll<ChannelUnreadState>(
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
      WHERE c.type IN ('text', 'rss')
      ORDER BY c.position ASC
    `,
    [userId]
  );
};

export const deleteMessagesByUser = async (userId: string, mode: MessageDeleteMode, hours?: number) => {
  if (mode === 'all') return deleteMessagesWhere('user_id = ?', [userId]);
  if (mode === 'hours') {
    const normalizedHours = Math.max(1, Math.floor(hours || 0));
    return deleteMessagesWhere("user_id = ? AND created_at >= datetime('now', ?)", [userId, `-${normalizedHours} hours`]);
  }
  return [];
};

export const createModerationAction = async (input: {
  targetUserId: string;
  moderatorUserId: string;
  actionType: ModerationActionType;
  reason?: string | null;
  deleteMode: MessageDeleteMode;
  deleteHours?: number | null;
  blacklistIdentity?: boolean;
  blacklistIp?: boolean;
  targetIp?: string | null;
  enforced?: boolean;
}): Promise<ModerationAction> => {
  const id = crypto.randomUUID();
  const enforcedValue = input.enforced ? 1 : 0;
  await dbRun(
    `
      INSERT INTO moderation_actions (
        id,
        target_user_id,
        moderator_user_id,
        action_type,
        reason,
        delete_mode,
        delete_hours,
        blacklist_identity,
        blacklist_ip,
        target_ip,
        enforced,
        enforced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END)
    `,
    [
      id,
      input.targetUserId,
      input.moderatorUserId,
      input.actionType,
      input.reason || null,
      input.deleteMode,
      input.deleteMode === 'hours' ? Math.max(1, Math.floor(input.deleteHours || 1)) : null,
      input.blacklistIdentity ? 1 : 0,
      input.blacklistIp ? 1 : 0,
      input.targetIp || null,
      enforcedValue,
      enforcedValue
    ]
  );

  return (await dbGet<ModerationAction>('SELECT * FROM moderation_actions WHERE id = ?', [id]))!;
};

export const markModerationActionEnforced = async (actionId: string): Promise<void> => {
  await dbRun('UPDATE moderation_actions SET enforced = 1, enforced_at = CURRENT_TIMESTAMP WHERE id = ?', [actionId]);
};

export const getPendingModerationActions = async (userId: string): Promise<ModerationAction[]> => {
  return dbAll<ModerationAction>(
    'SELECT * FROM moderation_actions WHERE target_user_id = ? AND enforced = 0 ORDER BY created_at ASC',
    [userId]
  );
};

export const createBanRule = async (input: {
  targetUserId?: string | null;
  targetPublicKey?: string | null;
  targetIp?: string | null;
  blacklistIdentity: boolean;
  blacklistIp: boolean;
  reason?: string | null;
  moderatorUserId: string;
}): Promise<BanRule> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO ban_rules (
        id,
        target_user_id,
        target_public_key,
        target_ip,
        blacklist_identity,
        blacklist_ip,
        reason,
        moderator_user_id,
        active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `,
    [
      id,
      input.targetUserId || null,
      input.targetPublicKey || null,
      input.targetIp || null,
      input.blacklistIdentity ? 1 : 0,
      input.blacklistIp ? 1 : 0,
      input.reason || null,
      input.moderatorUserId
    ]
  );

  return (await dbGet<BanRule>('SELECT * FROM ban_rules WHERE id = ?', [id]))!;
};

export const getMatchingActiveBan = async (input: {
  targetUserId?: string | null;
  targetPublicKey?: string | null;
  targetIp?: string | null;
}): Promise<BanRule | undefined> => {
  const effectiveUserId = input.targetUserId || null;
  const effectivePublicKey = input.targetPublicKey || null;
  const effectiveIp = input.targetIp || null;

  return dbGet<BanRule>(
    `
      SELECT *
      FROM ban_rules
      WHERE active = 1
        AND (
          (
            blacklist_identity = 1
            AND (
              (? IS NOT NULL AND target_user_id = ?)
              OR (? IS NOT NULL AND target_public_key = ?)
            )
          )
          OR (
            blacklist_ip = 1
            AND (? IS NOT NULL AND target_ip = ?)
          )
        )
      ORDER BY created_at DESC
      LIMIT 1
    `,
    [
      effectiveUserId,
      effectiveUserId,
      effectivePublicKey,
      effectivePublicKey,
      effectiveIp,
      effectiveIp
    ]
  );
};

export const getChannelMessages = async (
  channel_id: string,
  limit: number = 25,
  before?: MessagePageCursor
): Promise<MessagePage> => {
  const normalizedLimit = Math.max(1, Math.min(25, Math.floor(limit)));

  const queryParams: Array<string | number> = [channel_id];
  let whereCursorClause = '';
  if (before) {
    // If the message at the cursor is gone, repeat its second: clients skip what they already have.
    whereCursorClause = `AND (created_at < ? OR (created_at = ?
      AND rowid < COALESCE((SELECT rowid FROM messages WHERE id = ?), 9223372036854775807)))`;
    queryParams.push(before.createdAt, before.createdAt, before.id);
  }

  queryParams.push(normalizedLimit + 1);

  const messages = await dbAll<Omit<Message, 'reactions'>>(
    `
      SELECT *
      FROM messages
      WHERE channel_id = ?
      ${whereCursorClause}
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `,
    queryParams
  );

  const hasMore = messages.length > normalizedLimit;
  const pageMessages = hasMore ? messages.slice(0, normalizedLimit) : messages;
  const avatarUrlCache: UserAvatarClientUrlCache = new Map();
  const replyMap = await getMessageReplyReferences(pageMessages.map((message) => message.id), avatarUrlCache);
  const messagesWithReactions = await enrichMessagesWithReactions(pageMessages);
  const persistedS3Config = await getPersistedS3ConfigForMessageSerialization();
  
  const authorIds = [...new Set(messagesWithReactions.map(message => message.user_id))];
  const authors = authorIds.length ? await dbAll<User>(
    `SELECT ${userColumns} FROM users WHERE id IN (${authorIds.map(() => '?').join(',')})`, authorIds) : [];
  const resolved = await Promise.all(authors.map(user => resolveUserAvatarForClientWithCache(user, persistedS3Config, avatarUrlCache)));
  const server = await getServer();
  // With roles, like live messages, so that names keep their colour after a reload.
  const hydrated: User[] = server ? await hydrateUsersWithServerRoles(server.id, resolved) : resolved;
  const users = new Map(hydrated.map(user => [user.id, user]));
  const messagesWithUsers: MessageWithUserAndEmbedData[] = await Promise.all(messagesWithReactions
    .filter(message => users.has(message.user_id))
    .map(message => withMessageEmbeds({ ...message, user: users.get(message.user_id)!, reply_to_message: replyMap[message.id] || null })));

  return {
    messages: messagesWithUsers.reverse(), // Return in chronological order
    hasMore
  };
};

export const reserveRssItem = async (
  channelId: string,
  itemKey: string,
  contentFingerprint: string | null = null
): Promise<boolean> => {
  return (await db.run(
    'INSERT OR IGNORE INTO rss_channel_items (channel_id, item_key, content_fingerprint, message_id) VALUES (?, ?, ?, NULL)',
    [channelId, itemKey, contentFingerprint]
  )) > 0;
};

export const completeRssItem = async (channelId: string, itemKey: string, messageId: string): Promise<void> => {
  await dbRun(
    'UPDATE rss_channel_items SET message_id = ? WHERE channel_id = ? AND item_key = ?',
    [messageId, channelId, itemKey]
  );
};

export const releaseRssItemReservation = async (channelId: string, itemKey: string): Promise<void> => {
  await dbRun('DELETE FROM rss_channel_items WHERE channel_id = ? AND item_key = ?', [channelId, itemKey]);
};
