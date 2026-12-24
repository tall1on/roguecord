import type { HandlerMap } from '../registry';
import {
  createBanRule,
  createModerationAction,
  deleteMessagesByUser,
  getLastIps,
  getUserById,
  getUserServerRoles,
  MessageDeleteMode
} from '../../models';
import { getHighestRolePosition } from '../../permissions';
import { ClientConnection, connectionManager } from '../connectionManager';
import { revokeInbox } from '../inbox';
import { deleteStoredFiles } from '../shared/files';
import { requireServerPermission } from '../shared/permissionContext';
import { removeUserFromDriveChannels } from './voice';

const parseDeleteMode = (input: unknown): MessageDeleteMode => {
  if (typeof input !== 'string') return 'none';
  const normalized = input.trim().toLowerCase();
  if (normalized === 'all') return 'all';
  if (normalized === 'hours' || normalized === 'hour' || normalized === 'last_hour' || normalized === 'lasthour' || normalized === '1h') {
    return 'hours';
  }
  return 'none';
};

const extractDeleteOptions = (payload: {
  deleteMode?: unknown;
  delete_mode?: unknown;
  deleteHours?: unknown;
  delete_hours?: unknown;
  deleteLastHour?: unknown;
  lastHour?: unknown;
}) => {
  const rawDeleteMode = payload?.deleteMode ?? payload?.delete_mode;
  const inferredHoursMode = payload?.deleteLastHour === true || payload?.lastHour === true;
  const deleteMode = inferredHoursMode ? 'hours' : parseDeleteMode(rawDeleteMode);

  const rawDeleteHours = payload?.deleteHours ?? payload?.delete_hours;
  const parsedHours =
    typeof rawDeleteHours === 'number'
      ? rawDeleteHours
      : typeof rawDeleteHours === 'string'
        ? Number(rawDeleteHours)
        : undefined;

  const deleteHours =
    deleteMode === 'hours'
      ? Math.max(1, Math.floor(Number.isFinite(parsedHours as number) ? (parsedHours as number) : 1))
      : undefined;

  return { deleteMode, deleteHours } as const;
};

export const normalizeIp = (value?: string): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  return trimmed;
};

const isProtectedSystemOrRssBotUser = (user: { role?: string | null; public_key?: string | null; username?: string | null }): boolean => {
  const role = (user.role || '').trim().toLowerCase();
  const publicKey = (user.public_key || '').trim();
  const username = (user.username || '').trim();

  if (role === 'system') return true;
  if (publicKey === '__system__' || publicKey === '__rss_bot__') return true;
  return role === 'bot' && username === 'RSS Bot';
};

const handleKickMember = async (
  client: ClientConnection,
  payload: {
    targetUserId: string;
    reason?: string;
    deleteMode?: MessageDeleteMode;
    delete_mode?: MessageDeleteMode;
    deleteHours?: number;
    delete_hours?: number;
    deleteLastHour?: boolean;
    lastHour?: boolean;
  }
) => {
  if (!client.userId) return;
  const moderationContext = await requireServerPermission(client, 'moderate_members', 'Insufficient permissions');
  if (!moderationContext) {
    return;
  }
  const moderator = moderationContext.user;

  const targetUserId = payload?.targetUserId;
  if (!targetUserId || targetUserId === moderator.id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid target user' } }));
    return;
  }

  const targetUser = await getUserById(targetUserId);
  if (!targetUser) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Target user not found' } }));
    return;
  }

  if (isProtectedSystemOrRssBotUser(targetUser)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'System and RSS bot users cannot be kicked' } }));
    return;
  }

  const targetRoles = await getUserServerRoles(moderationContext.serverId, targetUser.id, targetUser.role);
  if (getHighestRolePosition(targetRoles) >= getHighestRolePosition(moderationContext.roles)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only moderate members below your highest role' } }));
    return;
  }

  const { deleteMode, deleteHours } = extractDeleteOptions(payload || {});
  const reason = (payload?.reason || '').trim() || 'You were kicked from this server.';
  const targetIp = normalizeIp(connectionManager.getUserIp(targetUser.id) || (await getLastIps(targetUser.id)).get(targetUser.id));

  if (deleteMode !== 'none') {
    void deleteStoredFiles(await deleteMessagesByUser(targetUser.id, deleteMode, deleteHours));
  }

  const isOnlineNow = connectionManager.isUserOnline(targetUser.id);
  await createModerationAction({
    targetUserId: targetUser.id,
    moderatorUserId: moderator.id,
    actionType: 'kick',
    reason,
    deleteMode,
    deleteHours,
    targetIp,
    enforced: isOnlineNow
  });

  connectionManager.broadcastToAuthenticated({
    type: 'member_removed',
    payload: {
      actionType: 'kick',
      userId: targetUser.id,
      reason,
      deleteMode,
      deleteHours: deleteHours || null
    }
  });

  await revokeInbox(targetUser.id);
  if (isOnlineNow) {
    connectionManager.sendToUser(targetUser.id, {
      type: 'moderation_action_enforced',
      payload: {
        actionType: 'kick',
        reason,
        deleteMode,
        deleteHours: deleteHours || null,
        blacklistIdentity: false,
        blacklistIp: false,
        targetIp
      }
    });
    connectionManager.closeUserConnections(targetUser.id);
    await removeUserFromDriveChannels(targetUser.id);
  }

  client.ws.send(JSON.stringify({
    type: 'moderation_action_applied',
    payload: {
      actionType: 'kick',
      targetUserId: targetUser.id,
      enforcedImmediately: isOnlineNow,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      targetIp
    }
  }));
};

const handleBanMember = async (
  client: ClientConnection,
  payload: {
    targetUserId: string;
    reason?: string;
    deleteMode?: MessageDeleteMode;
    delete_mode?: MessageDeleteMode;
    deleteHours?: number;
    delete_hours?: number;
    deleteLastHour?: boolean;
    lastHour?: boolean;
    blacklistIdentity?: boolean;
    blacklistIp?: boolean;
  }
) => {
  if (!client.userId) return;
  const moderationContext = await requireServerPermission(client, 'moderate_members', 'Insufficient permissions');
  if (!moderationContext) {
    return;
  }
  const moderator = moderationContext.user;

  const targetUserId = payload?.targetUserId;
  if (!targetUserId || targetUserId === moderator.id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid target user' } }));
    return;
  }

  const targetUser = await getUserById(targetUserId);
  if (!targetUser) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Target user not found' } }));
    return;
  }

  if (isProtectedSystemOrRssBotUser(targetUser)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'System and RSS bot users cannot be banned' } }));
    return;
  }

  const targetRoles = await getUserServerRoles(moderationContext.serverId, targetUser.id, targetUser.role);
  if (getHighestRolePosition(targetRoles) >= getHighestRolePosition(moderationContext.roles)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only moderate members below your highest role' } }));
    return;
  }

  const { deleteMode, deleteHours } = extractDeleteOptions(payload || {});
  const reason = (payload?.reason || '').trim() || 'You were banned from this server.';
  const blacklistIdentity = payload?.blacklistIdentity !== false;
  const blacklistIp = payload?.blacklistIp === true;
  const targetIp = normalizeIp(connectionManager.getUserIp(targetUser.id) || (await getLastIps(targetUser.id)).get(targetUser.id));

  if (!blacklistIdentity && !blacklistIp) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'At least one blacklist dimension is required' } }));
    return;
  }

  if (blacklistIp && !targetIp) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Cannot apply IP blacklist without a known target IP' } }));
    return;
  }

  if (deleteMode !== 'none') {
    void deleteStoredFiles(await deleteMessagesByUser(targetUser.id, deleteMode, deleteHours));
  }

  await createBanRule({
    targetUserId: targetUser.id,
    targetPublicKey: targetUser.public_key,
    targetIp,
    blacklistIdentity,
    blacklistIp,
    reason,
    moderatorUserId: moderator.id
  });

  const isOnlineNow = connectionManager.isUserOnline(targetUser.id);
  await createModerationAction({
    targetUserId: targetUser.id,
    moderatorUserId: moderator.id,
    actionType: 'ban',
    reason,
    deleteMode,
    deleteHours,
    blacklistIdentity,
    blacklistIp,
    targetIp,
    enforced: isOnlineNow
  });

  connectionManager.broadcastToAuthenticated({
    type: 'member_removed',
    payload: {
      actionType: 'ban',
      userId: targetUser.id,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      blacklistIdentity,
      blacklistIp
    }
  });

  await revokeInbox(targetUser.id);
  if (isOnlineNow) {
    connectionManager.sendToUser(targetUser.id, {
      type: 'moderation_action_enforced',
      payload: {
        actionType: 'ban',
        reason,
        deleteMode,
        deleteHours: deleteHours || null,
        blacklistIdentity,
        blacklistIp,
        targetIp
      }
    });
    connectionManager.closeUserConnections(targetUser.id);
    await removeUserFromDriveChannels(targetUser.id);
  }

  client.ws.send(JSON.stringify({
    type: 'moderation_action_applied',
    payload: {
      actionType: 'ban',
      targetUserId: targetUser.id,
      enforcedImmediately: isOnlineNow,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      blacklistIdentity,
      blacklistIp,
      targetIp
    }
  }));
};

/** Message types this module answers. */
export const moderationHandlers: HandlerMap = {
  kick_member: handleKickMember,
  ban_member: handleBanMember
};
