import type { HandlerMap } from '../registry';
import { secretAttempts } from '../../attemptLimit';
import { recordAudit } from '../../audit';
import {
  createPrivilegeKey,
  deletePrivilegeKey,
  getMatchingActiveBan,
  getPrivilegeKey,
  getPrivilegeKeys,
  getServerRoleById,
  getUserById,
  redeemPrivilegeKey,
  type PrivilegeKey
} from '../../models';
import { canManageRole, canGrantRole, isAllUsersRoleKey } from '../../permissions';
import { hashSecret, randomCode, verifySecret } from '../../secrets';
import type { ClientConnection } from '../connectionManager';
import { readUseLimits, useLimitProblem } from '../shared/limits';
import { broadcastSerializedUserUpdate, getResolvedUser } from '../shared/members';
import { getPermissionContext, requireServerPermission } from '../shared/permissionContext';
import { reply, replyError } from '../shared/reply';

const MAX_KEYS = 200;
const MAX_NOTE_LENGTH = 100;
const PREFIX = 'RK';

/** RK-ID-SECRET, with dashes to read it out. The ID finds the key and can be shown; the secret cannot. */
const parseKey = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 100) return null;
  const match = /^RK([2-9A-Z]{8})([2-9A-Z]{24})$/.exec(value.toUpperCase().replace(/[\s-]/g, ''));
  return match && { id: match[1]!, secret: match[2]! };
};
/** Also for one with a typing mistake, which must not end up as a wrong admin key. */
export const isPrivilegeKey = (value: unknown): boolean => typeof value === 'string' && /^\s*RK-/i.test(value);

const describeKey = async ({ hash: _, ...key }: PrivilegeKey) => ({
  ...key,
  creator_name: (await getUserById(key.creator_id))?.username ?? null,
  problem: useLimitProblem(key)
});

const handleCreateKey = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const context = await requireServerPermission(client, 'manage_roles', 'You cannot create privilege keys');
  if (!context) return;
  const limits = readUseLimits(payload);
  const note = payload?.note ?? '';
  if (!limits || typeof note !== 'string' || note.length > MAX_NOTE_LENGTH || typeof payload?.role_id !== 'string') return replyError(client, 'Invalid privilege key');
  const role = await getServerRoleById(context.serverId, payload.role_id);
  if (!role || isAllUsersRoleKey(role.key)) return replyError(client, 'Role not found');
  if (!canGrantRole(context.roles, role)) return replyError(client, 'You can only create keys for roles that you may give to members yourself');
  if ((await getPrivilegeKeys()).length >= MAX_KEYS) return replyError(client, 'There are too many privilege keys. Delete some of them first.');

  const id = randomCode(8);
  const secret = randomCode(24);
  const key = await createPrivilegeKey({ ...limits, id, hash: await hashSecret(secret), role_id: role.id, creator_id: context.user.id, note: note.trim() || null });
  await recordAudit({
    actorId: context.user.id, action: 'key.create', targetType: 'key', targetId: id, targetName: key.note,
    details: { role: role.name, expiresAt: key.expires_at, maxUses: key.max_uses }
  });
  reply(client, 'privilege_key_created', { secret: [PREFIX, id, ...secret.match(/.{6}/g)!].join('-'), key: await describeKey(key) });
};

const handleGetKeys = async (client: ClientConnection) => {
  if (!await requireServerPermission(client, 'manage_roles', 'You cannot see privilege keys')) return;
  reply(client, 'privilege_keys_list', { keys: await Promise.all((await getPrivilegeKeys()).map(describeKey)) });
};

const handleDeleteKey = async (client: ClientConnection, payload: { id?: unknown }) => {
  const context = await requireServerPermission(client, 'manage_roles', 'You cannot delete privilege keys');
  if (!context) return;
  const key = typeof payload?.id === 'string' ? await getPrivilegeKey(payload.id) : undefined;
  if (!key) return replyError(client, 'Privilege key not found');
  const role = await getServerRoleById(context.serverId, key.role_id);
  if (role && key.creator_id !== context.user.id && !canManageRole(context.roles, role)) return replyError(client, 'You can only delete keys for roles below your highest role');
  if (await deletePrivilegeKey(key.id)) {
    await recordAudit({ actorId: context.user.id, action: 'key.revoke', targetType: 'key', targetId: key.id, targetName: key.note, details: { role: role?.name, uses: key.uses } });
  }
  reply(client, 'privilege_key_deleted', { id: key.id });
};

/** The key works as long as its creator could give the role by hand. */
async function findRole(key: PrivilegeKey) {
  const creator = await getPermissionContext(key.creator_id);
  if (!creator || await getMatchingActiveBan({ targetUserId: key.creator_id, targetPublicKey: creator.user.public_key })) return null;
  const role = await getServerRoleById(creator.serverId, key.role_id);
  return role && canManageRole(creator.roles, role) && canGrantRole(creator.roles, role) ? role : null;
}

/** Called by the handler of the admin key, because both are entered in the same field. */
export async function usePrivilegeKey(client: ClientConnection, value: unknown) {
  if (!client.userId) return;
  const { userId } = client;
  if (!secretAttempts.start(client.ipAddress)) return replyError(client, 'Too many attempts. Try again in a few minutes.');
  const parsed = parseKey(value);
  const key = parsed && await getPrivilegeKey(parsed.id);
  if (!parsed || !key || !await verifySecret(parsed.secret, key.hash)) return replyError(client, 'This key does not exist');
  secretAttempts.succeed(client.ipAddress);

  const role = await findRole(key);
  if (!role || useLimitProblem(key)) return replyError(client, 'This key has expired or was used up');
  const result = await redeemPrivilegeKey(key.id, userId);
  if (result === 'has_role') return replyError(client, `You already have the role ${role.name}`);
  if (result === 'used_up') return replyError(client, 'This key has expired or was used up');

  await recordAudit({ actorId: userId, action: 'key.use', targetType: 'key', targetId: key.id, targetName: key.note, details: { role: role.name, creatorId: key.creator_id } });
  const user = await getResolvedUser(userId);
  reply(client, 'role_updated', { role: user?.role || 'user', user, granted: { id: role.id, name: role.name } });
  await broadcastSerializedUserUpdate(user);
}

/** Message types this module answers. */
export const privilegeKeyHandlers: HandlerMap = {
  create_privilege_key: handleCreateKey,
  get_privilege_keys: handleGetKeys,
  delete_privilege_key: handleDeleteKey
};
