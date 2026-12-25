import type { HandlerMap } from '../registry';
import { recordAudit } from '../../audit';
import { deleteMemberTimeout, setMemberTimeout } from '../../models';
import type { ClientConnection } from '../connectionManager';
import { readDuration, readReason, requireLowerMember, sendError, sendTo } from '../shared/moderation';
import { requireServerPermission } from '../shared/permissionContext';
import { syncAccess } from './accessSync';

const MIN_SECONDS = 60;
const MAX_SECONDS = 28 * 24 * 60 * 60;

/** The rights of the member shrink in the access snapshot, and with them everything that asks for rights. */
const handleTimeoutMember = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'timeout_members', 'Insufficient permissions');
  const target = context && await requireLowerMember(client, context, payload?.targetUserId, 'timed out');
  if (!target) return;
  const seconds = readDuration(payload.duration_seconds, MIN_SECONDS, MAX_SECONDS);
  if (seconds === null) return sendError(client, 'Timeouts can last from one minute to 28 days');

  const reason = readReason(payload.reason);
  const until = Date.now() + seconds * 1000;
  await setMemberTimeout({ user_id: target.id, until, reason, moderator_user_id: context.user.id });
  await recordAudit({
    actorId: context.user.id, action: 'member.timeout', targetType: 'member', targetId: target.id, targetName: target.username, reason, details: { until }
  });
  await syncAccess();
  sendTo(client, 'moderation_action_applied', { actionType: 'timeout', targetUserId: target.id, until, reason });
};

const handleRemoveTimeout = async (client: ClientConnection, payload: any) => {
  const context = await requireServerPermission(client, 'timeout_members', 'Insufficient permissions');
  const target = context && await requireLowerMember(client, context, payload?.targetUserId, 'timed out');
  if (!target) return;
  if (!await deleteMemberTimeout(target.id)) return sendError(client, 'This member is not in a timeout');
  await recordAudit({
    actorId: context.user.id, action: 'member.timeout_remove', targetType: 'member', targetId: target.id, targetName: target.username
  });
  await syncAccess();
  sendTo(client, 'moderation_action_applied', { actionType: 'timeout_remove', targetUserId: target.id });
};

/** Message types this module answers. */
export const timeoutHandlers: HandlerMap = {
  timeout_member: handleTimeoutMember,
  remove_timeout: handleRemoveTimeout
};
