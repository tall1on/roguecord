import { secretAttempts } from '../../attemptLimit';
import { recordAudit } from '../../audit';
import {
  claimInvite,
  getInvite,
  getInviteByCode,
  getJoinSettings,
  getMatchingActiveBan,
  getServerRoles,
  releaseInvite,
  setUserServerRoles,
  type Invite,
  type JoinMode
} from '../../models';
import { canGrantRole, isAllUsersRoleKey, userHasPermission } from '../../permissions';
import { verifySecret } from '../../secrets';
import type { ClientConnection } from '../connectionManager';
import { useLimitProblem } from './limits';
import { getPermissionContext } from './permissionContext';
import { reply, replyError } from './reply';

export type JoinRequest = { code?: unknown; password?: unknown };

/** What lets somebody become a member. It is checked again when they do, because that can be much later. */
export type JoinProof = { by: 'open' } | { by: 'password'; hash: string } | { by: 'invite'; id: string };
type JoinRefusal = { mode: JoinMode; reason: 'missing' | 'invalid' | 'blocked'; message: string };

const text = (value: unknown) => typeof value === 'string' && value.length <= 256 ? value.trim() : '';

/** The creator of an invite as they are now, or null if they may not invite anybody any more. */
async function getInviter(userId: string) {
  const context = await getPermissionContext(userId);
  if (!context || !userHasPermission(context.roles, 'create_invites')) return null;
  return await getMatchingActiveBan({ targetUserId: userId, targetPublicKey: context.user.public_key }) ? null : context;
}

export type InviteProblem = 'expired' | 'used_up' | 'creator';
export const getInviteProblem = async (invite: Invite): Promise<InviteProblem | null> =>
  useLimitProblem(invite) ?? (await getInviter(invite.creator_id) ? null : 'creator');

const MISSING: Record<JoinMode, string> = {
  open: '',
  invite: 'This server only accepts new members with an invite.',
  password: 'This server asks new members for a password.'
};

/** Checks what somebody without an account shows to get in. */
export async function checkJoin(client: ClientConnection, join: JoinRequest | undefined): Promise<JoinProof | JoinRefusal> {
  const { mode, passwordHash } = await getJoinSettings();
  const code = text(join?.code).toUpperCase();
  const password = typeof join?.password === 'string' && join.password.length <= 256 ? join.password : '';
  const refuse = (reason: JoinRefusal['reason'], message: string): JoinProof | JoinRefusal => mode === 'open' ? { by: 'open' } : { mode, reason, message };

  if (!code && !password) return refuse('missing', MISSING[mode]);
  if (!secretAttempts.start(client.ipAddress)) return refuse('blocked', 'Too many attempts. Try again in a few minutes.');
  if (code) {
    const invite = await getInviteByCode(code);
    if (invite && !await getInviteProblem(invite)) {
      secretAttempts.succeed(client.ipAddress);
      return { by: 'invite', id: invite.id };
    }
    return refuse('invalid', mode === 'password'
      ? 'This invite does not work any more. You can enter the password of the server instead.'
      : 'This invite does not exist, has expired, or was used up.');
  }
  if (mode === 'password' && passwordHash && await verifySecret(password, passwordHash)) {
    secretAttempts.succeed(client.ipAddress);
    return { by: 'password', hash: passwordHash };
  }
  return refuse('invalid', mode === 'invite' ? MISSING.invite : 'That is not the password of this server.');
}

export const isRefusal = (result: JoinProof | JoinRefusal): result is JoinRefusal => 'reason' in result;

/** Older apps cannot ask for an invite or a password, so they only get a text. */
export function sendJoinRefusal(client: ClientConnection, refusal: JoinRefusal, understands: boolean) {
  if (understands) reply(client, 'auth:join_required', refusal);
  else replyError(client, `${refusal.message} Update Roguecord to join.`);
}

/** Uses the proof up, right before the account is created. Returns false if it became invalid. */
export async function claimJoin(proof: JoinProof): Promise<boolean> {
  if (proof.by === 'invite') {
    const invite = await getInvite(proof.id);
    return !!invite && !await getInviteProblem(invite) && claimInvite(invite.id);
  }
  const { mode, passwordHash } = await getJoinSettings();
  return mode === 'open' || (mode === 'password' && proof.by === 'password' && proof.hash === passwordHash);
}

export const releaseJoin = async (proof: JoinProof): Promise<void> => { if (proof.by === 'invite') await releaseInvite(proof.id); };

/** Gives whoever joins the roles of their invite, as far as its creator may still hand them out. */
export async function applyInvite(proof: JoinProof, user: { id: string; username: string }) {
  if (proof.by !== 'invite') return;
  const invite = await getInvite(proof.id);
  const inviter = invite && await getInviter(invite.creator_id);
  if (!invite || !inviter) return;
  const roles = invite.role_ids.length && userHasPermission(inviter.roles, 'manage_roles')
    ? (await getServerRoles(inviter.serverId)).filter((role) => invite.role_ids.includes(role.id) && !isAllUsersRoleKey(role.key) && canGrantRole(inviter.roles, role))
    : [];
  if (roles.length) {
    // Somebody who comes back still has roles.
    const own = (await getPermissionContext(user.id))?.roles ?? [];
    await setUserServerRoles(inviter.serverId, user.id, [...own, ...roles].map(({ id }) => id));
  }
  await recordAudit({
    actorId: user.id, action: 'invite.use', targetType: 'invite', targetId: invite.id,
    details: { creatorId: invite.creator_id, creatorName: inviter.user.username, roles: roles.map(({ name }) => name) }
  });
}
