import type { HandlerMap } from '../registry';
import { getAccess, type AccessSnapshot } from '../../access';
import { recordAudit } from '../../audit';
import { clearPermissionOverrides, getPermissionOverrides, getUserById, setPermissionOverride } from '../../models';
import {
  CHANNEL_PERMISSION_KEYS,
  getHighestRolePosition,
  isAdminRoleKey,
  isAllUsersRoleKey,
  parseChannelPermissions,
  resolveChannelPermissions,
  rolesIncludeAdmin,
  type OverrideSubject,
  type OverrideTarget,
  type PermissionOverride,
  type ServerPermission
} from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { sendError } from '../shared/channelAccess';
import { syncAccess } from './accessSync';

type Target = { type: OverrideTarget; id: string; category_id: string | null; name: string; granted: ReadonlySet<ServerPermission> };
type Rules = Pick<PermissionOverride, 'allow' | 'deny'>;
type Subject = Pick<PermissionOverride, 'subject_type' | 'subject_id'>;

const NOTHING: Rules = { allow: [], deny: [] };
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const without = (list: ServerPermission[], permission: ServerPermission) => list.filter((entry) => entry !== permission);

/** The category or channel of a request, if this member may see and change its permissions. */
function readTarget(client: ClientConnection, access: AccessSnapshot, payload: Record<string, unknown>): Target | null {
  const type = payload?.target_type as OverrideTarget;
  const id = text(payload?.target_id);
  const channel = type === 'channel' ? access.channel(id) : undefined;
  const found = channel ?? (type === 'category' ? access.categories.find((category) => category.id === id) : undefined);
  const granted = !found || !client.userId ? null
    : channel ? access.channelPermissions(client.userId, id) : access.categoryPermissions(client.userId, id);
  if (!found || !granted?.has('view_channel')) sendError(client, type === 'category' ? 'Category not found' : 'Channel not found');
  else if (!granted.has('manage_channels')) sendError(client, 'Insufficient permissions to edit channel permissions');
  else return { type, id, category_id: channel?.category_id ?? null, name: found.name, granted };
  return null;
}

const overridesOf = (access: AccessSnapshot, type: OverrideTarget, id: string) =>
  access.overrides.filter((entry) => entry.target_type === type && entry.target_id === id);

const rulesFor = (overrides: readonly PermissionOverride[], subject: Subject): Rules =>
  overrides.find((entry) => entry.subject_type === subject.subject_type && entry.subject_id === subject.subject_id) ?? NOTHING;

/** What this member may do in the target once it has these overrides. */
const grantedAfter = (access: AccessSnapshot, userId: string, target: Target, overrides: readonly PermissionOverride[]) =>
  resolveChannelPermissions({
    userId,
    roles: access.rolesOf(userId),
    channel: target.type === 'channel' ? { id: target.id, category_id: target.category_id } : { id: '', category_id: target.id },
    overrides: [...access.overrides.filter((entry) => entry.target_type !== target.type || entry.target_id !== target.id), ...overrides]
  });

const replaceRules = (target: Target, overrides: readonly PermissionOverride[], subject: Subject, rules: Rules): PermissionOverride[] => [
  ...overrides.filter((entry) => entry.subject_type !== subject.subject_type || entry.subject_id !== subject.subject_id),
  { target_type: target.type, target_id: target.id, ...subject, ...rules }
];

/** Why this member cannot change what a role or member may do in the target, or null if they can. */
function changeProblem(access: AccessSnapshot, userId: string, target: Target, subject: Subject, before: Rules, after: Rules): string | null {
  const roles = access.rolesOf(userId);
  const isAdmin = rolesIncludeAdmin(roles);
  const highest = getHighestRolePosition(roles);
  if (subject.subject_type === 'role') {
    const role = access.roles.find(({ id }) => id === subject.subject_id);
    if (!role) return 'Role not found';
    if (isAdminRoleKey(role.key)) return 'Admins always have all permissions';
    if (!isAdmin && getHighestRolePosition([role]) >= highest) return 'You can only change roles below your highest role';
  } else if (!isAdmin && (subject.subject_id === userId || getHighestRolePosition(access.rolesOf(subject.subject_id)) >= highest)) {
    return 'You can only change members below your highest role';
  }
  // Nobody can hand out, or take away, what they do not have here themselves.
  const changed = CHANNEL_PERMISSION_KEYS.filter((key) => after.allow.includes(key) !== before.allow.includes(key)
    || after.deny.includes(key) !== before.deny.includes(key));
  return changed.some((key) => !target.granted.has(key)) ? 'You can only change permissions you have here yourself' : null;
}

const LOCKED_OUT = 'With this change you could no longer see or manage this yourself';
const keepsControl = (granted: ReadonlySet<ServerPermission>) => granted.has('view_channel') && granted.has('manage_channels');

async function sendOverrides(client: ClientConnection, target: Pick<Target, 'type' | 'id' | 'category_id'>) {
  const [overrides, inherited] = await Promise.all([
    getPermissionOverrides(target.type, target.id),
    target.category_id ? getPermissionOverrides('category', target.category_id) : []
  ]);
  client.ws.send(JSON.stringify({
    type: 'permission_overrides',
    // `inherited` is what the category of a channel sets, which applies below its own.
    payload: { target_type: target.type, target_id: target.id, overrides, inherited }
  }));
}

/** Tells everybody what they gained or lost, notes the change and answers. */
async function finish(client: ClientConnection, target: Target, details: Record<string, unknown>) {
  await syncAccess();
  await recordAudit({
    actorId: client.userId!, action: `${target.type}.permissions`, targetType: target.type, targetId: target.id, targetName: target.name, details
  });
  await sendOverrides(client, target);
}

const handleGetOverrides = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const target = readTarget(client, await getAccess(), payload);
  if (target) await sendOverrides(client, target);
};

/** Replaces what one role or member is allowed and denied. Two empty lists remove the override. */
const handleSetOverride = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  const subject_type = payload?.subject_type as OverrideSubject;
  const subject: Subject = { subject_type, subject_id: text(payload?.subject_id) };
  const user = subject_type === 'member' ? await getUserById(subject.subject_id) : undefined;
  const access = await getAccess();
  const target = readTarget(client, access, payload);
  if (!target || !userId) return;
  if (subject_type !== 'role' && subject_type !== 'member') return sendError(client, 'Invalid permission payload');
  if (subject_type === 'member' && !user) return sendError(client, 'User not found');

  const allow = parseChannelPermissions(payload.allow);
  const after: Rules = { allow, deny: parseChannelPermissions(payload.deny).filter((permission) => !allow.includes(permission)) };
  const overrides = overridesOf(access, target.type, target.id);
  const before = rulesFor(overrides, subject);
  const problem = changeProblem(access, userId, target, subject, before, after);
  if (problem) return sendError(client, problem);
  if (!keepsControl(grantedAfter(access, userId, target, replaceRules(target, overrides, subject, after)))) return sendError(client, LOCKED_OUT);

  await setPermissionOverride({ target_type: target.type, target_id: target.id, ...subject, ...after });
  await finish(client, target, {
    ...subject,
    subject_name: user?.username ?? access.roles.find(({ id }) => id === subject.subject_id)?.name,
    before: { allow: before.allow, deny: before.deny },
    after
  });
};

/** Removes everything a channel changes, so that it follows its category again. All or nothing. */
const handleSyncOverrides = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  const access = await getAccess();
  const target = readTarget(client, access, { ...payload, target_type: 'channel', target_id: payload?.channel_id });
  if (!target || !userId) return;
  if (!target.category_id) return sendError(client, 'This channel is not in a category');

  const overrides = overridesOf(access, target.type, target.id);
  for (const entry of overrides) {
    const problem = changeProblem(access, userId, target, entry, entry, NOTHING);
    if (problem) return sendError(client, problem);
  }
  if (!keepsControl(grantedAfter(access, userId, target, []))) return sendError(client, LOCKED_OUT);
  if (overrides.length) await clearPermissionOverrides(target.type, target.id);
  await finish(client, target, { synced: true, removed: overrides.map(({ subject_type, subject_id, allow, deny }) => ({ subject_type, subject_id, allow, deny })) });
};

/** Hides a category or channel from everybody who is not allowed in extra, or opens it again. */
const handleSetPrivate = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const { userId } = client;
  const access = await getAccess();
  const target = readTarget(client, access, payload);
  const everyone = access.roles.find((role) => isAllUsersRoleKey(role.key));
  if (!target || !userId || !everyone) return;
  if (typeof payload.private !== 'boolean') return sendError(client, 'Invalid permission payload');

  const subject: Subject = { subject_type: 'role', subject_id: everyone.id };
  const overrides = overridesOf(access, target.type, target.id);
  const before = rulesFor(overrides, subject);
  let after: Rules = { allow: without(before.allow, 'view_channel'), deny: without(before.deny, 'view_channel') };
  if (payload.private) after.deny.push('view_channel');
  else {
    const visible = resolveChannelPermissions({
      userId: '',
      roles: [everyone],
      channel: target.type === 'channel' ? { id: target.id, category_id: target.category_id } : { id: '', category_id: target.id },
      overrides: [...access.overrides.filter((entry) => !overrides.includes(entry)), ...replaceRules(target, overrides, subject, after)]
    }).has('view_channel');
    // The category or the role itself hides it.
    if (!visible) after = { ...after, allow: [...after.allow, 'view_channel'] };
  }
  const problem = changeProblem(access, userId, target, subject, before, after);
  if (problem) return sendError(client, problem);

  const changes: [Subject, Rules][] = [[subject, after]];
  let next = replaceRules(target, overrides, subject, after);
  if (payload.private && !grantedAfter(access, userId, target, next).has('view_channel')) {
    // Whoever hides a channel keeps seeing it. That gives them nothing they did not have.
    const self: Subject = { subject_type: 'member', subject_id: userId };
    const own = rulesFor(next, self);
    const kept: Rules = { allow: [...without(own.allow, 'view_channel'), 'view_channel'], deny: without(own.deny, 'view_channel') };
    changes.push([self, kept]);
    next = replaceRules(target, next, self, kept);
  }
  if (!keepsControl(grantedAfter(access, userId, target, next))) return sendError(client, LOCKED_OUT);
  // The own access first: in between, nobody should lose more than they do in the end.
  for (const [entry, rules] of changes.reverse()) await setPermissionOverride({ target_type: target.type, target_id: target.id, ...entry, ...rules });
  await finish(client, target, { private: payload.private });
};

/** Message types this module answers. */
export const overrideHandlers: HandlerMap = {
  get_permission_overrides: handleGetOverrides,
  set_permission_override: handleSetOverride,
  sync_permission_overrides: handleSyncOverrides,
  set_private: handleSetPrivate
};
