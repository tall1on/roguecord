import type { HandlerMap } from '../registry';
import { recordAudit } from '../../audit';
import { getServerRoleById, getServerRoles, setRoleMentionable } from '../../models';
import { ALL_USERS_ROLE_KEY, canManageRole } from '../../permissions';
import { type ClientConnection, connectionManager } from '../connectionManager';
import { requireServerPermission } from '../shared/permissionContext';

const handleSetRoleMentionable = async (client: ClientConnection, payload: { role_id?: unknown; mentionable?: unknown }) => {
  const context = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to update roles');
  if (!context) return;
  const sendError = (message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));
  const roleId = payload?.role_id;
  const mentionable = payload?.mentionable;
  if (typeof roleId !== 'string' || typeof mentionable !== 'boolean') return sendError('Invalid role settings');

  const role = await getServerRoleById(context.serverId, roleId);
  if (!role || role.key === ALL_USERS_ROLE_KEY) return sendError('Role not found');
  if (!canManageRole(context.roles, role)) return sendError('You can only update roles below your highest role');

  if (role.mentionable !== mentionable) {
    await setRoleMentionable(role.id, mentionable);
    await recordAudit({
      actorId: context.user.id, action: 'role.update', targetType: 'role', targetId: role.id, targetName: role.name, details: { mentionable }
    });
  }
  connectionManager.broadcastToAuthenticated({
    type: 'server_roles_updated',
    payload: { serverId: context.serverId, roles: await getServerRoles(context.serverId) }
  });
};

/** Message types this module answers. */
export const mentionHandlers: HandlerMap = {
  set_role_mentionable: handleSetRoleMentionable
};
