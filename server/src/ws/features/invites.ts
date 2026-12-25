import type { HandlerMap } from '../registry';
import { recordAudit } from '../../audit';
import {
  countInvites,
  createInvite,
  deleteInvite,
  getInvite,
  getInvites,
  getJoinSettings,
  getServer,
  getServerRoles,
  getUserById,
  JOIN_MODES,
  setJoinSettings,
  type Invite,
  type JoinMode
} from '../../models';
import { canGrantRoles, isAllUsersRoleKey, userHasPermission } from '../../permissions';
import { hashSecret } from '../../secrets';
import { connectionManager, type ClientConnection } from '../connectionManager';
import { getInviteProblem } from '../shared/joining';
import { readUseLimits } from '../shared/limits';
import { hasResolvedPermission, requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';

const MAX_INVITES_PER_MEMBER = 100;
const MIN_PASSWORD_LENGTH = 4;
const MAX_PASSWORD_LENGTH = 128;

/** Only the creator sees the code. It can carry roles that somebody else may not hand out, not even to a second account of their own. */
const describeInvite = async (invite: Invite, viewerId: string) => ({
  ...invite,
  code: invite.creator_id === viewerId ? invite.code : null,
  code_start: invite.code.slice(0, 4),
  creator_name: (await getUserById(invite.creator_id))?.username ?? null,
  problem: await getInviteProblem(invite)
});

const handleCreateInvite = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const context = await requireServerPermission(client, 'create_invites', 'You cannot create invites on this server');
  if (!context) return;
  const limits = readUseLimits(payload);
  const role_ids = payload?.role_ids === undefined ? [] : payload.role_ids;
  if (!limits || !Array.isArray(role_ids) || role_ids.length > 50 || !role_ids.every((id): id is string => typeof id === 'string')) {
    return replyError(client, 'Invalid invite');
  }

  const roles = (await getServerRoles(context.serverId)).filter((role) => role_ids.includes(role.id) && !isAllUsersRoleKey(role.key));
  if (roles.length !== new Set(role_ids).size) return replyError(client, 'One of these roles does not exist any more');
  if (roles.length && !(userHasPermission(context.roles, 'manage_roles') && canGrantRoles(context.roles, roles))) {
    return replyError(client, 'You can only add roles that you may give to members yourself');
  }
  if (await countInvites(context.user.id) >= MAX_INVITES_PER_MEMBER) return replyError(client, 'You have too many invites. Revoke some of them first.');

  const invite = await createInvite({ ...limits, creator_id: context.user.id, role_ids: roles.map(({ id }) => id) });
  await recordAudit({
    actorId: context.user.id, action: 'invite.create', targetType: 'invite', targetId: invite.id,
    details: { expiresAt: invite.expires_at, maxUses: invite.max_uses, roles: roles.map(({ name }) => name) }
  });
  reply(client, 'invite_created', { invite: await describeInvite(invite, context.user.id) });
};

const handleGetInvites = async (client: ClientConnection) => {
  if (!client.userId) return;
  const { userId } = client;
  const all = await hasResolvedPermission(userId, 'manage_invites');
  const invites = await getInvites(all ? undefined : userId);
  reply(client, 'invites_list', { all, invites: await Promise.all(invites.map((invite) => describeInvite(invite, userId))) });
};

const handleRevokeInvite = async (client: ClientConnection, payload: { id?: unknown }) => {
  if (!client.userId) return;
  const invite = typeof payload?.id === 'string' ? await getInvite(payload.id) : undefined;
  if (!invite || (invite.creator_id !== client.userId && !await hasResolvedPermission(client.userId, 'manage_invites'))) {
    return replyError(client, 'Invite not found');
  }
  if (await deleteInvite(invite.id)) await recordAudit({
    actorId: client.userId, action: 'invite.revoke', targetType: 'invite', targetId: invite.id,
    details: { creatorId: invite.creator_id, creatorName: (await getUserById(invite.creator_id))?.username ?? null, uses: invite.uses }
  });
  reply(client, 'invite_revoked', { id: invite.id });
};

const handleGetJoinSettings = async (client: ClientConnection) => {
  if (client.userId) reply(client, 'join_settings', { mode: (await getJoinSettings()).mode });
};

const handleUpdateJoinSettings = async (client: ClientConnection, payload: { mode?: unknown; password?: unknown }) => {
  const context = await requireServerPermission(client, 'manage_server_settings', 'You cannot change who may join');
  if (!context) return;
  const mode = JOIN_MODES.find((entry) => entry === payload?.mode) as JoinMode | undefined;
  const password = payload?.password ?? null;
  if (!mode || (password !== null && typeof password !== 'string')) return replyError(client, 'Invalid settings');

  const before = await getJoinSettings();
  let passwordHash: string | null = null;
  if (mode === 'password') {
    if (password !== null) {
      if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        return replyError(client, `The password needs ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
      }
      passwordHash = await hashSecret(password);
    } else passwordHash = before.passwordHash;
    if (!passwordHash) return replyError(client, 'Enter a password for new members');
  }

  await setJoinSettings({ mode, passwordHash });
  if (mode !== before.mode || passwordHash !== before.passwordHash) await recordAudit({
    actorId: context.user.id, action: 'server.join_settings', targetType: 'server', targetId: context.serverId, targetName: (await getServer())?.title,
    details: { from: before.mode, to: mode, passwordChanged: passwordHash !== null && passwordHash !== before.passwordHash }
  });
  connectionManager.broadcastToAuthenticated({ type: 'join_settings', payload: { mode } });
};

/** Message types this module answers. */
export const inviteHandlers: HandlerMap = {
  create_invite: handleCreateInvite,
  get_invites: handleGetInvites,
  revoke_invite: handleRevokeInvite,
  get_join_settings: handleGetJoinSettings,
  update_join_settings: handleUpdateJoinSettings
};
