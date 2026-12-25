import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { getUserById } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { sendError } from '../shared/channelAccess';
import { requireServerPermission } from '../shared/permissionContext';
import { sendRolePreview } from '../shared/permissionView';

const MAX_PREVIEW_ROLES = 100;

/** Every permission of a member in a channel, with the step that decided it. */
const handleExplainPermissions = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  if (!userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const user_id = typeof payload?.user_id === 'string' ? payload.user_id : '';
  const access = await getAccess();
  if (!access.can(userId, channel_id, 'view_channel')) return sendError(client, 'Channel not found');
  if (!access.can(userId, channel_id, 'manage_channels') && !access.serverPermissions(userId).has('manage_roles')) {
    return sendError(client, 'Insufficient permissions to see the permissions of members');
  }
  if (!user_id || !(await getUserById(user_id))) return sendError(client, 'User not found');
  const reasons = [...access.explain(user_id, channel_id)!].map(([permission, reason]) => ({ permission, ...reason }));
  client.ws.send(JSON.stringify({ type: 'permission_explanation', payload: { user_id, channel_id, reasons } }));
};

/** Starts to look at the server like somebody with only these roles, or stops without any. It changes nothing else. */
const handlePreviewRoles = async (client: ClientConnection, payload: Record<string, unknown>) => {
  if (!client.userId) return;
  const roleIds = Array.isArray(payload?.role_ids) ? payload.role_ids.filter((id): id is string => typeof id === 'string') : [];
  if (roleIds.length > MAX_PREVIEW_ROLES) return sendError(client, 'Too many roles');
  if (!roleIds.length) {
    client.rolePreview = undefined;
    client.ws.send(JSON.stringify({ type: 'role_preview', payload: { role_ids: [], permissions: null } }));
    return;
  }
  if (!(await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to view the server as a role'))) return;
  client.rolePreview = { roleIds, sent: '' };
  sendRolePreview(client, await getAccess());
};

/** Message types this module answers. */
export const permissionInsightHandlers: HandlerMap = {
  explain_permissions: handleExplainPermissions,
  preview_roles: handlePreviewRoles
};
