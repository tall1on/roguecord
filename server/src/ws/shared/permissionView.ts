import type { AccessSnapshot } from '../../access';
import {
  CHANNEL_PERMISSION_KEYS,
  isAdminRoleKey,
  isAllUsersRoleKey,
  PERMISSIONS_VERSION,
  resolveChannelPermissions,
  type ServerPermission
} from '../../permissions';
import type { ClientConnection } from '../connectionManager';

type Granted = ReadonlySet<ServerPermission>;

/** Permissions per channel and category. Most of them are the same, so each distinct list is sent once. */
function packPermissions(channels: [string, Granted][], categories: [string, Granted][], uncategorized: Granted) {
  const sets: string[][] = [];
  const known = new Map<string, number>();
  const add = (granted: Granted) => {
    const list = CHANNEL_PERMISSION_KEYS.filter((key) => granted.has(key));
    const key = list.join();
    let index = known.get(key);
    if (index === undefined) {
      known.set(key, index = sets.length);
      sets.push(list);
    }
    return index;
  };
  const pack = (entries: [string, Granted][]) => Object.fromEntries(entries.map(([id, granted]) => [id, add(granted)]));
  return { version: PERMISSIONS_VERSION, channels: pack(channels), categories: pack(categories), uncategorized: add(uncategorized), sets };
}

/** What one client may do in the channels and categories they can see. */
export const describePermissions = (access: AccessSnapshot, userId: string) => packPermissions(
  access.visibleChannels(userId).map(({ id }) => [id, access.channelPermissions(userId, id)]),
  access.visibleCategories(userId).map(({ id }) => [id, access.categoryPermissions(userId, id)]),
  access.categoryPermissions(userId, null)
);

/** What somebody with only these roles may do, limited to what this member can see themselves. */
function describeRoles(access: AccessSnapshot, userId: string, roleIds: readonly string[]) {
  const roles = access.roles.filter((role) => isAllUsersRoleKey(role.key) || roleIds.includes(role.id));
  const resolve = (channel: { id: string; category_id: string | null }) =>
    resolveChannelPermissions({ userId: '', roles, channel, overrides: access.overrides });
  const channels = access.visibleChannels(userId)
    .map((channel) => ({ channel, granted: resolve(channel) }))
    .filter(({ granted }) => granted.has('view_channel'));
  const used = new Set(channels.map(({ channel }) => channel.category_id));
  const categories = access.visibleCategories(userId)
    .map(({ id }): [string, Granted] => [id, resolve({ id: '', category_id: id })])
    .filter(([id, granted]) => used.has(id) || granted.has('view_channel'));
  return packPermissions(channels.map(({ channel, granted }) => [channel.id, granted]), categories, resolve({ id: '', category_id: null }));
}

/** Sends the view of the roles a client looks at, if there is news. It ends when the right or the roles are gone. */
export function sendRolePreview(client: ClientConnection, access: AccessSnapshot): void {
  const { rolePreview, userId } = client;
  if (!rolePreview || !userId) return;
  const allowed = access.serverPermissions(userId).has('manage_roles');
  const role_ids = allowed
    ? access.roles.filter((role) => rolePreview.roleIds.includes(role.id) && !isAdminRoleKey(role.key)).map((role) => role.id)
    : [];
  const data = JSON.stringify({
    type: 'role_preview',
    payload: { role_ids, permissions: role_ids.length ? describeRoles(access, userId, role_ids) : null }
  });
  if (!role_ids.length) client.rolePreview = undefined;
  if (data === rolePreview.sent) return;
  rolePreview.sent = data;
  client.ws.send(data);
}
