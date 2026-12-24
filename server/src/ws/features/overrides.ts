import type { HandlerMap } from '../registry';
import { getAccess, type AccessSnapshot } from '../../access';
import { getPermissionOverrides, getUserById, setPermissionOverride } from '../../models';
import {
  CHANNEL_PERMISSION_KEYS,
  getHighestRolePosition,
  isAdminRoleKey,
  parseChannelPermissions,
  rolesIncludeAdmin,
  type OverrideSubject,
  type OverrideTarget
} from '../../permissions';
import type { ClientConnection } from '../connectionManager';
import { syncAccess } from './accessSync';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const sendError = (client: ClientConnection, message: string) => client.ws.send(JSON.stringify({ type: 'error', payload: { message } }));

/** The category or channel of a request, if this member may see and change its permissions. */
function readTarget(client: ClientConnection, access: AccessSnapshot, payload: Record<string, unknown>) {
  const type = payload?.target_type as OverrideTarget;
  const id = text(payload?.target_id);
  const exists = type === 'channel' ? !!access.channel(id) : type === 'category' && access.categories.some((category) => category.id === id);
  const granted = !exists || !client.userId ? null
    : type === 'channel' ? access.channelPermissions(client.userId, id) : access.categoryPermissions(client.userId, id);
  if (!granted?.has('view_channel')) sendError(client, type === 'category' ? 'Category not found' : 'Channel not found');
  else if (!granted.has('manage_channels')) sendError(client, 'Insufficient permissions to edit channel permissions');
  else return { type, id, granted };
  return null;
}

async function sendOverrides(client: ClientConnection, target_type: OverrideTarget, target_id: string) {
  const overrides = await getPermissionOverrides(target_type, target_id);
  client.ws.send(JSON.stringify({ type: 'permission_overrides', payload: { target_type, target_id, overrides } }));
}

const handleGetOverrides = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const target = readTarget(client, await getAccess(), payload);
  if (target) await sendOverrides(client, target.type, target.id);
};

/** Replaces what one role or member is allowed and denied. Two empty lists remove the override. */
const handleSetOverride = async (client: ClientConnection, payload: Record<string, unknown>) => {
  const access = await getAccess();
  const { userId } = client;
  const target = readTarget(client, access, payload);
  if (!target || !userId) return;

  const subject_type = payload.subject_type as OverrideSubject;
  const subject_id = text(payload.subject_id);
  const roles = access.rolesOf(userId);
  const isAdmin = rolesIncludeAdmin(roles);
  const highest = getHighestRolePosition(roles);
  if (subject_type === 'role') {
    const role = access.roles.find(({ id }) => id === subject_id);
    if (!role) return sendError(client, 'Role not found');
    if (isAdminRoleKey(role.key)) return sendError(client, 'Admins always have all permissions');
    if (!isAdmin && getHighestRolePosition([role]) >= highest) return sendError(client, 'You can only change roles below your highest role');
  } else if (subject_type === 'member') {
    if (!(await getUserById(subject_id))) return sendError(client, 'User not found');
    if (!isAdmin && (subject_id === userId || getHighestRolePosition(access.rolesOf(subject_id)) >= highest)) {
      return sendError(client, 'You can only change members below your highest role');
    }
  } else return sendError(client, 'Invalid permission payload');

  const allow = parseChannelPermissions(payload.allow);
  const deny = parseChannelPermissions(payload.deny).filter((permission) => !allow.includes(permission));
  const before = (await getPermissionOverrides(target.type, target.id))
    .find((entry) => entry.subject_type === subject_type && entry.subject_id === subject_id);
  // Nobody can hand out, or take away, what they do not have here themselves.
  const changed = CHANNEL_PERMISSION_KEYS.filter((key) => allow.includes(key) !== !!before?.allow.includes(key)
    || deny.includes(key) !== !!before?.deny.includes(key));
  if (changed.some((key) => !target.granted.has(key))) return sendError(client, 'You can only change permissions you have here yourself');

  await setPermissionOverride({ target_type: target.type, target_id: target.id, subject_type, subject_id, allow, deny });
  await syncAccess();
  await sendOverrides(client, target.type, target.id);
};

/** Message types this module answers. */
export const overrideHandlers: HandlerMap = {
  get_permission_overrides: handleGetOverrides,
  set_permission_override: handleSetOverride
};
