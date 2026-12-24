import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_SERVER_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  explainChannelPermissions,
  normalizeServerRolePermissions,
  parseChannelPermissions,
  parseServerPermissions,
  resolveChannelPermissions,
  userHasPermission,
  type PermissionOverride,
  type ServerPermission
} from '../src/permissions';

const everyone = { id: 'all', key: 'all_users', permissions: DEFAULT_MEMBER_PERMISSIONS, position: 0 };
const helper = { id: 'helper', key: 'helper', permissions: ['manage_messages'], position: 1 };
const guest = { id: 'guest', key: 'guest', permissions: [], position: 2 };
const admin = { id: 'admin', key: 'admin', permissions: [], position: 9 };
const channel = { id: 'c', category_id: 'k' };
const override = (target: 'category' | 'channel', subject: 'role' | 'member', id: string, allow: ServerPermission[], deny: ServerPermission[] = []): PermissionOverride =>
  ({ target_type: target, target_id: target === 'channel' ? 'c' : 'k', subject_type: subject, subject_id: id, allow, deny });
const resolve = (overrides: PermissionOverride[], roles = [everyone, helper, guest]) =>
  resolveChannelPermissions({ userId: 'u', roles: roles as any, channel, overrides });

test('without overrides a channel follows the roles', () => {
  assert.deepEqual([...resolve([])].sort(), [...DEFAULT_MEMBER_PERMISSIONS, 'manage_messages'].sort());
});

test('the more specific override wins: everyone, roles, member; category, channel', () => {
  const denyAll = override('category', 'role', 'all', [], ['send_messages']);
  assert.ok(!resolve([denyAll]).has('send_messages'));
  assert.ok(resolve([denyAll, override('category', 'role', 'helper', ['send_messages'])]).has('send_messages'));
  assert.ok(resolve([denyAll, override('channel', 'role', 'all', ['send_messages'])]).has('send_messages'));
  const member = override('category', 'member', 'u', ['send_messages']);
  assert.ok(resolve([denyAll, member]).has('send_messages'));
  // A channel override of everybody comes after the category, even after its member override.
  assert.ok(!resolve([member, override('channel', 'role', 'all', [], ['send_messages'])]).has('send_messages'));
  assert.ok(!resolve([override('channel', 'member', 'someone else', ['mention_everyone'])]).has('mention_everyone'));
});

test('one role that allows beats another that denies', () => {
  const deny = override('channel', 'role', 'guest', [], ['speak']);
  assert.ok(!resolve([deny]).has('speak'));
  assert.ok(resolve([deny, override('channel', 'role', 'helper', ['speak'])]).has('speak'));
});

test('without seeing a channel nothing is possible in it; admins cannot be locked out', () => {
  const hidden = override('channel', 'role', 'all', ['connect'], ['view_channel']);
  const granted = resolve([hidden]);
  for (const key of ['view_channel', 'connect', 'send_messages', 'manage_messages'] as const) assert.ok(!granted.has(key), key);
  assert.ok(granted.has('create_invites'), 'server permissions stay');
  assert.deepEqual([...resolve([hidden], [everyone, admin])], ALL_SERVER_PERMISSIONS);
});

test('explanations name what decided', () => {
  const reasons = explainChannelPermissions({ userId: 'u', roles: [everyone, helper, guest] as any, channel,
    overrides: [override('category', 'role', 'guest', [], ['speak'])] });
  assert.deepEqual(reasons.get('speak'), { granted: false, by: 'override', target_type: 'category', subject_type: 'role', subjectIds: ['guest'] });
  assert.deepEqual(reasons.get('manage_messages'), { granted: true, by: 'roles', roleIds: ['helper'] });
  assert.deepEqual(reasons.get('ban_members'), { granted: false, by: 'roles', roleIds: [] });
});

test('stored and sent permissions are cleaned', () => {
  assert.deepEqual(parseServerPermissions('["moderate_members","nonsense","__proto__","constructor"]'),
    ['kick_members', 'ban_members', 'timeout_members', 'view_member_ips']);
  assert.deepEqual(parseChannelPermissions(['manage_roles', 'speak', 5]), ['speak']);
  // Taking everything from the role of all members is a choice, not missing data.
  assert.deepEqual(normalizeServerRolePermissions('all_users', '[]', { fallbackToLegacy: true }), []);
  assert.ok(userHasPermission([{ key: 'mod', permissions: '[]' }], 'kick_members'), 'roles from before permissions keep working');
});
