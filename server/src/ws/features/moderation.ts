import type { HandlerMap } from '../registry';
import { getAccess } from '../../access';
import { recordAudit } from '../../audit';
import {
  createBanRule,
  createModerationAction,
  deleteMessagesByUser,
  getActiveBans,
  getLastIps,
  getUserById,
  type MessageDeleteMode,
  revokeBan,
  setMustRejoin,
  type User
} from '../../models';
import { getHighestRolePosition, rolesIncludeAdmin, userHasPermission } from '../../permissions';
import { ClientConnection, connectionManager } from '../connectionManager';
import { revokeInbox } from '../inbox';
import { removeBot } from '../shared/bots';
import { broadcastToChannel } from '../shared/channelAccess';
import { deleteStoredFiles } from '../shared/files';
import {
  readDuration, readReason, requestIdOf, requireLowerMember, sendError, sendTo, sendToMembersWith
} from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';
import { removeUserFromDriveChannels } from './voice';

const BANS_PER_PAGE = 50;
const MIN_BAN_SECONDS = 60;
const MAX_BAN_SECONDS = 5 * 366 * 24 * 60 * 60;
const MAX_DELETE_HOURS = 24 * 366;
const MESSAGES_PER_EVENT = 10_000;

const parseDeleteMode = (input: unknown): MessageDeleteMode => {
  if (typeof input !== 'string') return 'none';
  const normalized = input.trim().toLowerCase();
  if (normalized === 'all') return 'all';
  if (normalized === 'hours' || normalized === 'hour' || normalized === 'last_hour' || normalized === 'lasthour' || normalized === '1h') {
    return 'hours';
  }
  return 'none';
};

const extractDeleteOptions = (payload: any) => {
  const deleteMode = payload?.deleteLastHour === true || payload?.lastHour === true
    ? 'hours'
    : parseDeleteMode(payload?.deleteMode ?? payload?.delete_mode);
  const hours = Number(payload?.deleteHours ?? payload?.delete_hours);
  return {
    deleteMode,
    deleteHours: deleteMode === 'hours' ? Math.min(MAX_DELETE_HOURS, Math.max(1, Math.floor(Number.isFinite(hours) ? hours : 1))) : undefined
  } as const;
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

const getIpOf = async (userId: string) => normalizeIp(connectionManager.getUserIp(userId) || (await getLastIps(userId)).get(userId));

/** For the audit log, which never contains the address itself. */
const describeBan = (identity?: boolean, ip?: boolean) => [identity && 'account', ip && 'IP address'].filter(Boolean).join(' and ');

type Removal = {
  actionType: 'kick' | 'ban';
  reason: string | null;
  deleteMode: MessageDeleteMode;
  deleteHours?: number;
  blacklistIdentity?: boolean;
  blacklistIp?: boolean;
  expiresAt?: number | null;
};

/** What kicks and bans have in common: messages, history, telling everybody and ending the connections. */
async function removeMember(client: ClientConnection, target: User, targetIp: string | null, removal: Removal, mayViewIp: boolean) {
  const { actionType, reason, deleteMode, deleteHours, ...ban } = removal;
  if (deleteMode !== 'none') {
    const { files, byChannel } = await deleteMessagesByUser(target.id, deleteMode, deleteHours);
    for (const [channel_id, ids] of byChannel) {
      for (let start = 0; start < ids.length; start += MESSAGES_PER_EVENT) {
        await broadcastToChannel(channel_id, { type: 'messages_deleted', payload: { channel_id, message_ids: ids.slice(start, start + MESSAGES_PER_EVENT) } });
      }
    }
    void deleteStoredFiles(files);
  }

  await setMustRejoin(target.id, true);
  const isOnlineNow = connectionManager.isUserConnected(target.id);
  await createModerationAction({
    targetUserId: target.id,
    moderatorUserId: client.userId!,
    actionType,
    reason,
    deleteMode,
    deleteHours,
    blacklistIdentity: ban.blacklistIdentity,
    blacklistIp: ban.blacklistIp,
    targetIp,
    enforced: isOnlineNow
  });
  await recordAudit({
    actorId: client.userId!,
    action: `member.${actionType}`,
    targetType: 'member',
    targetId: target.id,
    targetName: target.username,
    reason,
    details: {
      ...(actionType === 'ban' ? { banned: describeBan(ban.blacklistIdentity, ban.blacklistIp), until: ban.expiresAt ?? null } : {}),
      ...(deleteMode === 'none' ? {} : { deleted_messages: deleteMode === 'all' ? 'all' : `${deleteHours} h` })
    }
  });

  const options = { actionType, deleteMode, deleteHours: deleteHours || null };
  // The reason is between the moderators and the member.
  connectionManager.broadcastToAuthenticated({ type: 'member_removed', payload: { ...options, userId: target.id } });

  await revokeInbox(target.id);
  // It would only connect again.
  if (target.is_bot) await removeBot(target.id);
  if (isOnlineNow) {
    connectionManager.sendToUser(target.id, {
      type: 'moderation_action_enforced',
      payload: { ...options, ...ban, reason, blacklistIdentity: ban.blacklistIdentity === true, blacklistIp: ban.blacklistIp === true }
    });
    connectionManager.closeUserConnections(target.id);
    await removeUserFromDriveChannels(target.id);
  }

  sendTo(client, 'moderation_action_applied', {
    ...options, ...ban, reason, targetUserId: target.id, enforcedImmediately: isOnlineNow, ...(mayViewIp ? { targetIp } : {})
  });
}

const handleKickMember = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'kick_members', 'Insufficient permissions');
  const target = context && await requireLowerMember(client, context, payload?.targetUserId, 'kicked');
  if (!target) return;
  await removeMember(client, target, await getIpOf(target.id), {
    actionType: 'kick', reason: readReason(payload.reason), ...extractDeleteOptions(payload)
  }, userHasPermission(context.roles, 'view_member_ips'));
};

const handleBanMember = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'ban_members', 'Insufficient permissions');
  const target = context && await requireLowerMember(client, context, payload?.targetUserId, 'banned');
  if (!target) return;

  const blacklistIdentity = payload.blacklistIdentity !== false;
  const blacklistIp = payload.blacklistIp === true;
  const seconds = payload.duration_seconds == null ? null : readDuration(payload.duration_seconds, MIN_BAN_SECONDS, MAX_BAN_SECONDS);
  if (payload.duration_seconds != null && seconds === null) return sendError(client, 'Bans can last from one minute to five years');
  if (!blacklistIdentity && !blacklistIp) return sendError(client, 'At least one blacklist dimension is required');
  const targetIp = await getIpOf(target.id);
  if (blacklistIp && !targetIp) return sendError(client, 'Cannot apply IP blacklist without a known target IP');

  const reason = readReason(payload.reason);
  const expiresAt = seconds === null ? null : Date.now() + seconds * 1000;
  await createBanRule({
    targetUserId: target.id,
    targetPublicKey: target.public_key,
    targetIp,
    blacklistIdentity,
    blacklistIp,
    reason,
    moderatorUserId: context.user.id,
    expiresAt
  });
  await removeMember(client, target, targetIp, {
    actionType: 'ban', reason, ...extractDeleteOptions(payload), blacklistIdentity, blacklistIp, expiresAt
  }, userHasPermission(context.roles, 'view_member_ips'));
  await announceBans();
};

/** Open ban lists load themselves again. */
const announceBans = async () => sendToMembersWith(await getAccess(), 'ban_members', { type: 'bans_changed', payload: {} });

const handleGetBans = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'ban_members', 'Insufficient permissions');
  if (!context) return;
  const access = await getAccess();
  const mayViewIps = userHasPermission(context.roles, 'view_member_ips');
  const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 100).toLocaleLowerCase() : '';
  const offset = Number.isSafeInteger(payload?.offset) && payload.offset > 0 ? payload.offset as number : 0;

  const bans = (await getActiveBans()).filter((ban) => !query || [ban.username, ban.account_name, ban.reason, ban.moderator_name,
    ...(mayViewIps && ban.blacklist_ip ? [ban.target_ip] : [])].some((value) => value?.toLocaleLowerCase().includes(query)));
  const own = getHighestRolePosition(context.roles);
  sendTo(client, 'bans_list', {
    request_id: requestIdOf(payload),
    offset,
    total: bans.length,
    bans: bans.slice(offset, offset + BANS_PER_PAGE).map((ban) => ({
      id: ban.id,
      user_id: ban.target_user_id,
      username: ban.username,
      account_name: ban.account_name,
      identity: ban.blacklist_identity === 1,
      by_ip: ban.blacklist_ip === 1,
      ip: mayViewIps && ban.blacklist_ip ? ban.target_ip : null,
      reason: ban.reason,
      moderator_name: ban.moderator_name,
      created_at: Date.parse(`${ban.created_at.replace(' ', 'T')}Z`) || null,
      expires_at: ban.expires_at,
      can_lift: rolesIncludeAdmin(context.roles) || !ban.target_user_id || getHighestRolePosition(access.rolesOf(ban.target_user_id)) < own
    }))
  });
};

const handleUnban = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'ban_members', 'Insufficient permissions');
  if (!context) return;
  const [ban] = typeof payload?.ban_id === 'string' ? await getActiveBans(payload.ban_id) : [];
  if (!ban) return sendError(client, 'This ban is already gone');
  const roles = ban.target_user_id ? (await getAccess()).rolesOf(ban.target_user_id) : [];
  if (!rolesIncludeAdmin(context.roles) && getHighestRolePosition(roles) >= getHighestRolePosition(context.roles)) {
    return sendError(client, 'You can only moderate members below your highest role');
  }
  if (!await revokeBan(ban.id)) return sendError(client, 'This ban is already gone');
  await recordAudit({
    actorId: context.user.id,
    action: 'member.unban',
    targetType: 'member',
    targetId: ban.target_user_id,
    targetName: ban.username,
    details: { banned: describeBan(ban.blacklist_identity === 1, ban.blacklist_ip === 1) }
  });
  sendTo(client, 'member_unbanned', { ban_id: ban.id });
  await announceBans();
};

/** For the ban dialog. The addresses that came with the member list are as old as the connection. */
const handleGetMemberIp = async (client: ClientConnection, payload: any) => {
  if (!await requireServerPermission(client, 'view_member_ips', 'Insufficient permissions')) return;
  const user = typeof payload?.user_id === 'string' ? await getUserById(payload.user_id) : undefined;
  if (!user) return sendError(client, 'Target user not found');
  sendTo(client, 'member_ip', { user_id: user.id, ip: await getIpOf(user.id) });
};

/** Message types this module answers. */
export const moderationHandlers: HandlerMap = {
  kick_member: handleKickMember,
  ban_member: handleBanMember,
  get_bans: handleGetBans,
  unban_member: handleUnban,
  get_member_ip: handleGetMemberIp
};
