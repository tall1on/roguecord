import type { HandlerMap } from '../registry';
import { recordAudit } from '../../audit';
import {
  createServerRole,
  deleteServerRole,
  getServerRoleById,
  getServerRoles,
  getUserById,
  getUsers,
  getUserServerRoles,
  reorderServerRoles,
  setUserServerRoles,
  updateServerRole,
  userHasServerRoleKey
} from '../../models';
import {
  ADMIN_ROLE_KEY,
  ALL_USERS_ROLE_KEY,
  canGrantPermissions,
  canGrantRoles,
  canManageMemberWithRoles,
  canManageRole,
  getHighestRolePosition,
  parseServerPermissions,
  rolesIncludeAdmin,
  type ServerPermission
} from '../../permissions';
import { ClientConnection, connectionManager } from '../connectionManager';
import { broadcastSerializedUserUpdate, getResolvedUser } from '../shared/members';
import { getActiveServerId, requireServerPermission } from '../shared/permissionContext';

const normalizeRoleName = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 64);
};

const normalizeRoleColor = (value: unknown) => {
  if (value == null) return null;
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  if (!/^#([0-9a-fA-F]{6})$/.test(normalized)) return null;
  return normalized.toLowerCase();
};

const broadcastServerRoles = async (serverId: string) => {
  const roles = await getServerRoles(serverId);
  connectionManager.broadcastToAuthenticated({
    type: 'server_roles_updated',
    payload: { serverId, roles }
  });
};

export const sendServerRoles = async (client: ClientConnection, serverId: string) => {
  const roles = await getServerRoles(serverId);
  client.ws.send(JSON.stringify({
    type: 'server_roles_list',
    payload: { serverId, roles }
  }));
};

const normalizeRolePermissionsInput = (value: unknown): ServerPermission[] => parseServerPermissions(value);

const handleGetServerRoles = async (client: ClientConnection, payload: { serverId?: string }) => {
  if (!client.userId) return;

  const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  if (!serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID is required' } }));
    return;
  }

  const activeServerId = await getActiveServerId();
  if (activeServerId && serverId !== activeServerId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server does not match the active server' } }));
    return;
  }

  try {
    await sendServerRoles(client, serverId);
  } catch (error) {
    console.error('Failed to read server roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read server roles' } }));
  }
};

const handleCreateServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; name?: string; color?: string | null; permissions?: unknown; position?: number | null }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to create roles', requestedServerId);
  if (!permissionContext) return;

  const normalizedName = normalizeRoleName(payload?.name);
  const colorProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'color'));
  const normalizedColor = colorProvided ? normalizeRoleColor(payload?.color) : null;
  const permissions = normalizeRolePermissionsInput(payload?.permissions);

  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role name is required' } }));
    return;
  }
  if (colorProvided && payload?.color != null && normalizedColor == null) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role color must be a hex value like #5865f2' } }));
    return;
  }
  if (!canGrantPermissions(permissionContext.roles, permissions)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only grant permissions you already have' } }));
    return;
  }

  const requestedPosition = Number(payload?.position);
  const actingHighestPosition = getHighestRolePosition(permissionContext.roles);
  const isAdminManager = rolesIncludeAdmin(permissionContext.roles);
  const position = Number.isInteger(requestedPosition) && requestedPosition > 0
    ? requestedPosition
    : isAdminManager
      ? undefined
      : actingHighestPosition - 1;

  if (!isAdminManager && (!Number.isFinite(Number(position)) || Number(position) < 1 || Number(position) >= actingHighestPosition)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'New roles must be below your highest role' } }));
    return;
  }

  try {
    const role = await createServerRole({
      serverId: permissionContext.serverId,
      name: normalizedName,
      color: normalizedColor,
      permissions,
      position: position ?? null
    });

    client.ws.send(JSON.stringify({
      type: 'server_role_created',
      payload: { serverId: permissionContext.serverId, role }
    }));
    await broadcastServerRoles(permissionContext.serverId);
    await recordAudit({ actorId: client.userId, action: 'role.create', targetType: 'role', targetId: role.id, targetName: role.name, details: { color: role.color, permissions } });
  } catch (error) {
    console.error('Failed to create server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create server role' } }));
  }
};

const handleUpdateServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; roleId?: string; name?: string; color?: string | null; permissions?: unknown }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to update roles', requestedServerId);
  if (!permissionContext) return;

  const roleId = typeof payload?.roleId === 'string' ? payload.roleId.trim() : '';
  const normalizedName = normalizeRoleName(payload?.name);
  const colorProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'color'));
  const normalizedColor = colorProvided ? normalizeRoleColor(payload?.color) : null;
  const permissionsProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'permissions'));
  const permissions = permissionsProvided ? normalizeRolePermissionsInput(payload?.permissions) : null;

  if (!roleId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role ID is required' } }));
    return;
  }
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role name is required' } }));
    return;
  }
  if (colorProvided && payload?.color != null && normalizedColor == null) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role color must be a hex value like #5865f2' } }));
    return;
  }

  try {
    const roleToUpdate = await getServerRoleById(permissionContext.serverId, roleId);
    if (!roleToUpdate) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role not found' } }));
      return;
    }
    if (!canManageRole(permissionContext.roles, roleToUpdate)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only update roles below your highest role' } }));
      return;
    }
    // Only what changes counts: a lower role can have permissions that this member does not have.
    const added = (permissions ?? []).filter((permission) => !roleToUpdate.permissions.includes(permission));
    const removed = permissions ? roleToUpdate.permissions.filter((permission) => !permissions.includes(permission)) : [];
    if (!canGrantPermissions(permissionContext.roles, [...added, ...removed])) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only change permissions you already have' } }));
      return;
    }

    const updatedRole = await updateServerRole({
      serverId: permissionContext.serverId,
      roleId,
      name: normalizedName,
      color: colorProvided ? normalizedColor : roleToUpdate.color,
      ...(permissionsProvided ? { permissions } : {})
    });

    client.ws.send(JSON.stringify({
      type: 'server_role_updated',
      payload: { serverId: permissionContext.serverId, role: updatedRole }
    }));

    await broadcastServerRoles(permissionContext.serverId);
    const details = {
      ...(updatedRole.name !== roleToUpdate.name ? { name: { from: roleToUpdate.name, to: updatedRole.name } } : {}),
      ...(updatedRole.color !== roleToUpdate.color ? { color: { from: roleToUpdate.color, to: updatedRole.color } } : {}),
      ...(added.length ? { added } : {}),
      ...(removed.length ? { removed } : {})
    };
    if (Object.keys(details).length) {
      await recordAudit({ actorId: client.userId, action: 'role.update', targetType: 'role', targetId: roleId, targetName: roleToUpdate.name, details });
    }
  } catch (error) {
    console.error('Failed to update server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to update server role' } }));
  }
};

const handleDeleteServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; roleId?: string }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to delete roles', requestedServerId);
  if (!permissionContext) return;

  const roleId = typeof payload?.roleId === 'string' ? payload.roleId.trim() : '';
  if (!roleId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role ID is required' } }));
    return;
  }

  try {
    const role = await getServerRoleById(permissionContext.serverId, roleId);
    if (!role) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role not found' } }));
      return;
    }
    if (!role.isDeletable || role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role cannot be deleted' } }));
      return;
    }
    if (!canManageRole(permissionContext.roles, role)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only delete roles below your highest role' } }));
      return;
    }

    await deleteServerRole(permissionContext.serverId, roleId);
    client.ws.send(JSON.stringify({
      type: 'server_role_deleted',
      payload: { serverId: permissionContext.serverId, roleId }
    }));
    await broadcastServerRoles(permissionContext.serverId);
    await recordAudit({ actorId: client.userId, action: 'role.delete', targetType: 'role', targetId: roleId, targetName: role.name });
  } catch (error) {
    console.error('Failed to delete server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete server role' } }));
  }
};

const handleReorderServerRoles = async (
  client: ClientConnection,
  payload: { serverId?: string; roles?: Array<{ id?: string; roleId?: string; position?: number }>; roleIds?: string[] }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to reorder roles', requestedServerId);
  if (!permissionContext) return;

  const updates = Array.isArray(payload?.roles)
    ? payload.roles.map((entry) => ({
      roleId: typeof entry?.roleId === 'string' ? entry.roleId.trim() : typeof entry?.id === 'string' ? entry.id.trim() : '',
      position: Number(entry?.position)
    }))
    : Array.isArray(payload?.roleIds)
      ? payload.roleIds.map((roleId, index) => ({ roleId: typeof roleId === 'string' ? roleId.trim() : '', position: index + 1 }))
      : [];

  if (!updates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role reorder payload is required' } }));
    return;
  }

  try {
    const roles = await getServerRoles(permissionContext.serverId);
    const roleById = new Map(roles.map((role) => [role.id, role]));
    const seenRoleIds = new Set<string>();
    const actingHighestPosition = getHighestRolePosition(permissionContext.roles);
    const isAdminManager = rolesIncludeAdmin(permissionContext.roles);

    for (const update of updates) {
      const role = roleById.get(update.roleId);
      if (!role || seenRoleIds.has(update.roleId) || !Number.isInteger(update.position) || update.position < 1) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid role reorder payload' } }));
        return;
      }
      if (role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Default roles cannot be manually reordered' } }));
        return;
      }
      if (!canManageRole(permissionContext.roles, role) || (!isAdminManager && update.position >= actingHighestPosition)) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only reorder roles below your highest role' } }));
        return;
      }
      seenRoleIds.add(update.roleId);
    }

    const updatedRoles = await reorderServerRoles(permissionContext.serverId, updates);
    client.ws.send(JSON.stringify({
      type: 'server_roles_reordered',
      payload: { serverId: permissionContext.serverId, roles: updatedRoles }
    }));
    await broadcastServerRoles(permissionContext.serverId);
    await recordAudit({ actorId: client.userId, action: 'role.reorder', details: { roles: [...updatedRoles].reverse().map(({ name }) => name) } });
  } catch (error) {
    console.error('Failed to reorder server roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder server roles' } }));
  }
};

const handleAssignMemberRoles = async (
  client: ClientConnection,
  payload: { serverId?: string; userId?: string; roleIds?: string[] }
) => {
  if (!client.userId) return;

  const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
  const roleIds = Array.isArray(payload?.roleIds)
    ? payload.roleIds.filter((roleId): roleId is string => typeof roleId === 'string' && roleId.trim().length > 0)
    : [];

  if (!serverId || !userId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID and user ID are required' } }));
    return;
  }

  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to assign member roles', serverId);
  if (!permissionContext) return;

  try {
    const targetUser = await getUserById(userId);
    if (!targetUser) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
      return;
    }

    const [targetRoles, availableRoles] = await Promise.all([
      getUserServerRoles(serverId, targetUser.id, targetUser.role),
      getServerRoles(serverId)
    ]);

    const requestedRoleIdSet = new Set(roleIds);
    const requestedServerRoles = availableRoles.filter((role) => requestedRoleIdSet.has(role.id));
    if (requestedServerRoles.length !== requestedRoleIdSet.size) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'One or more requested roles were not found' } }));
      return;
    }

    const targetHasAdminRole = targetRoles.some((role) => role.key === ADMIN_ROLE_KEY);
    const requestedHasAdminRole = requestedServerRoles.some((role) => role.key === ADMIN_ROLE_KEY);

    if (userId === client.userId && targetHasAdminRole && !requestedHasAdminRole) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You cannot remove your own admin role' } }));
      return;
    }

    if (userId === client.userId || !canManageMemberWithRoles(permissionContext.roles, targetRoles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only edit members below your highest role' } }));
      return;
    }

    const addedRoles = requestedServerRoles.filter((role) => !targetRoles.some(({ id }) => id === role.id));
    if (!canGrantRoles(permissionContext.roles, addedRoles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only assign roles below your highest role with permissions you already have' } }));
      return;
    }

    if (targetHasAdminRole && !requestedHasAdminRole) {
      const otherAdmins = await getUsers();
      let otherAdminExists = false;

      for (const user of otherAdmins) {
        if (user.id === targetUser.id) {
          continue;
        }

        if (await userHasServerRoleKey(serverId, user, [ADMIN_ROLE_KEY])) {
          otherAdminExists = true;
          break;
        }
      }

      if (!otherAdminExists) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Cannot remove the last admin role from the server' } }));
        return;
      }
    }

    await setUserServerRoles(serverId, userId, roleIds);
    const hydratedUser = await getResolvedUser(userId);
    if (!hydratedUser) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
      return;
    }

    await broadcastSerializedUserUpdate(hydratedUser);

    client.ws.send(JSON.stringify({
      type: 'member_roles_updated',
      payload: {
        serverId,
        user: hydratedUser,
        roleIds: hydratedUser.role_ids || []
      }
    }));
    const removedRoles = targetRoles.filter((role) => role.key !== ALL_USERS_ROLE_KEY && !requestedRoleIdSet.has(role.id));
    if (addedRoles.length || removedRoles.length) {
      await recordAudit({
        actorId: client.userId, action: 'member.roles', targetType: 'member', targetId: userId, targetName: targetUser.username,
        details: { added: addedRoles.map(({ name }) => name), removed: removedRoles.map(({ name }) => name) }
      });
    }
  } catch (error) {
    console.error('Failed to assign member roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to assign member roles' } }));
  }
};

/** Message types this module answers. */
export const roleHandlers: HandlerMap = {
  get_server_roles: handleGetServerRoles,
  create_server_role: handleCreateServerRole,
  update_server_role: handleUpdateServerRole,
  delete_server_role: handleDeleteServerRole,
  reorder_server_roles: handleReorderServerRoles,
  assign_member_roles: handleAssignMemberRoles
};
