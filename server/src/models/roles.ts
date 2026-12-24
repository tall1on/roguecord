import crypto from 'node:crypto';
import { invalidateAccess } from '../access';
import { normalizeStoredServerRolePositions, prisma } from '../db';
import {
  ADMIN_ROLE_KEY,
  ALL_SERVER_PERMISSIONS,
  ALL_USERS_ROLE_KEY,
  DEFAULT_MEMBER_PERMISSIONS,
  getHighestRole,
  normalizeRoleKey,
  normalizeServerRolePermissions,
  serializeServerRolePermissions,
  type ServerPermission
} from '../permissions';
import { dbAll, dbGet, dbRun } from './store';
import type { User } from './users';

export interface ServerRole {
  id: string;
  serverId: string;
  key: string;
  name: string;
  color: string | null;
  permissions: ServerPermission[];
  isDefault: boolean;
  isDeletable: boolean;
  /** Whether everybody may mention it, also without the permission to mention everyone. */
  mentionable: boolean;
  position: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface UserWithServerRoles extends User {
  role_ids: string[];
  roles: ServerRole[];
}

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
    mentionable: Boolean(row.mentionable),
    position: Number.isFinite(Number(row.position)) ? Number(row.position) : 0,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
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
    [crypto.randomUUID(), serverId, ALL_USERS_ROLE_KEY, JSON.stringify(DEFAULT_MEMBER_PERMISSIONS), serverId, ALL_USERS_ROLE_KEY]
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
      ADMIN_ROLE_KEY,
      JSON.stringify(ALL_SERVER_PERMISSIONS),
      JSON.stringify([]),
      serverId,
      ALL_USERS_ROLE_KEY,
      ADMIN_ROLE_KEY
    ]
  );

  await normalizeStoredServerRolePositions(serverId);
  invalidateAccess();
};

const seededRoles = new Map<string, Promise<void>>();

/** Seeds the built-in roles once per process. Reads must not write: every login and permission check gets here. */
export const ensureDefaultRolesForServer = (serverId: string): Promise<void> => {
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
  invalidateAccess();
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
    // Everybody has the role of all members, also when only another role is stored.
    const roles = roleIds ? serverRoles.filter((role) => roleIds.has(role.id) || role.key === ALL_USERS_ROLE_KEY) : [];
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
  invalidateAccess();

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

  // Editing a built-in role must not change its fixed name, nor the permissions of admins.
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
    await tx.channel_permission_overrides.deleteMany({ where: { subject_type: 'role', subject_id: roleId } });
    await tx.server_roles.deleteMany({ where: { server_id: serverId, id: roleId } });
  });

  await normalizeStoredServerRolePositions(serverId);
  invalidateAccess();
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
  invalidateAccess();
  return getServerRoles(serverId);
};
