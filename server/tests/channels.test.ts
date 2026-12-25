import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { AuditEntry } from '../src/audit';
import type { OverrideSubject, OverrideTarget, ServerPermission } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
let everyone: string;
const audit: AuditEntry[] = [];
type Member = Awaited<ReturnType<TestServer['member']>>;

before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
});

const setOverride = (target: string, subject: string, allow: ServerPermission[], deny: ServerPermission[],
  type: OverrideTarget = 'channel', subjectType: OverrideSubject = 'role') =>
  s.models.setPermissionOverride({ target_type: type, target_id: target, subject_type: subjectType, subject_id: subject, allow, deny });
const settled = () => (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();
const get = async (id: string) => (await s.models.getChannelById(id))!;

/** Sends a message and returns the error it causes, if any. */
async function attempt(c: Member, type: string, payload: object | null): Promise<string | undefined> {
  c.clear();
  await c.send(type, payload);
  return c.last('error')?.message;
}

test('channels can be edited, everybody sees it, and it is noted', async () => {
  const [admin, user] = [await s.member('Editor'), await s.member('Reader')];
  await s.makeAdmin(admin.id);
  const from = await s.models.createCategory('From', 1), to = await s.models.createCategory('To', 2);
  const { id } = await s.channel('text', from.id);
  await s.channel('text', to.id);
  await user.send('get_channels', {});
  await settled();
  audit.length = 0;
  user.clear();
  assert.equal(await attempt(admin, 'update_channel', { channel_id: id, name: '  new   name ', topic: ' Line\r\ntwo ', slowmode_seconds: 30, category_id: to.id }), undefined);
  assert.deepEqual(admin.last('channel_updated'), { channel_id: id });
  const seen = user.last('channels_reordered').channels.find((entry: any) => entry.id === id);
  assert.deepEqual([seen.name, seen.topic, seen.slowmode_seconds, seen.category_id, seen.position], ['new name', 'Line\ntwo', 30, to.id, 1]);
  assert.deepEqual(audit.map(({ action, targetId, actorId }) => [action, targetId, actorId]), [['channel.update', id, admin.id]]);
  assert.deepEqual(audit[0].details!.category, { from: 'From', to: 'To' });

  user.clear();
  assert.equal(await attempt(admin, 'update_channel', { channel_id: id, name: 'new name' }), undefined);
  assert.deepEqual([user.messages.length, audit.length], [0, 1], 'nothing changed');
  assert.equal(await attempt(admin, 'update_channel', { channel_id: id, topic: '' }), undefined);
  assert.equal((await get(id)).topic, null);

  assert.equal(await attempt(admin, 'update_category', { category_id: to.id, name: 'Renamed' }), undefined);
  assert.equal(user.last('categories_reordered').categories.find((entry: any) => entry.id === to.id).name, 'Renamed');
  user.clear();
  assert.equal(await attempt(admin, 'reorder_categories', { categories: [{ id: from.id, position: 8 }, { id: to.id, position: 7 }] }), undefined);
  assert.equal(user.last('categories_reordered').categories.find((entry: any) => entry.id === to.id).position, 7);
  admin.leave(); user.leave();
});

test('editing refuses nonsense', async () => {
  const admin = await s.member('Nonsense');
  await s.makeAdmin(admin.id);
  const [text, voice, rss] = [await s.channel(), await s.channel('voice'), await s.channel('rss')];
  const category = await s.models.createCategory('Fine', 3);
  for (const [payload, expected] of [
    [{ name: '   ' }, /name is required/], [{ name: 5 }, /name is required/], [{ name: 'x'.repeat(101) }, /100 characters/],
    [{ topic: 5 }, /Invalid channel topic/], [{ topic: 'x'.repeat(1025) }, /1024/],
    [{ slowmode_seconds: -1 }, /Slowmode must/], [{ slowmode_seconds: 21601 }, /Slowmode must/], [{ slowmode_seconds: 1.5 }, /Slowmode must/],
    [{ slowmode_seconds: '5' }, /Slowmode must/], [{ slowmode_seconds: null }, /Slowmode must/],
    [{ category_id: 'missing' }, /Category not found/], [{ category_id: 4 }, /Category not found/], [{ category_id: { id: category.id } }, /Category not found/],
    [{ feed_url: 'https://example.com' }, /Only RSS/]
  ] as const) assert.match(await attempt(admin, 'update_channel', { channel_id: text.id, ...payload }) ?? '', expected, JSON.stringify(payload));
  assert.match(await attempt(admin, 'update_channel', { channel_id: voice.id, slowmode_seconds: 5 }) ?? '', /messages have slowmode/);
  for (const feed_url of ['', 'nonsense', 'file:///etc/passwd', `https://example.com/${'x'.repeat(2048)}`]) {
    assert.match(await attempt(admin, 'update_channel', { channel_id: rss.id, feed_url }) ?? '', /RSS/, feed_url.slice(0, 30));
  }
  assert.equal(await attempt(admin, 'update_channel', { channel_id: rss.id, feed_url: ' https://example.com/feed.xml ' }), undefined);
  assert.equal((await get(rss.id)).feed_url, 'https://example.com/feed.xml');
  assert.deepEqual(await get(text.id), text, 'nothing was saved');
  assert.match(await attempt(admin, 'update_channel', null) ?? '', /Channel not found/);
  assert.match(await attempt(admin, 'update_category', { category_id: category.id, name: '' }) ?? '', /name is required/);
  assert.match(await attempt(admin, 'update_category', { category_id: 'missing', name: 'x' }) ?? '', /Category not found/);
  for (const payload of [null, {}, { name: 4, type: 'text' }, { name: 'x', type: 'nonsense' }, { name: 'x', type: ['text'] }]) {
    assert.notEqual(await attempt(admin, 'create_channel', payload), undefined);
  }
  admin.leave();
});

test('editing needs the right in that channel, and hidden ones do not exist', async () => {
  const [manager, user] = [await s.member('Local manager'), await s.member('Nobody')];
  const mine = await s.models.createCategory('Mine', 4), other = await s.models.createCategory('Other', 5), hidden = await s.models.createCategory('Hidden', 6);
  const { id } = await s.channel('text', mine.id);
  const secret = await s.channel('text', hidden.id);
  await setOverride(mine.id, manager.id, ['manage_channels'], [], 'category', 'member');
  await setOverride(hidden.id, everyone, [], ['view_channel'], 'category');
  assert.match(await attempt(user, 'update_channel', { channel_id: id, name: 'x' }) ?? '', /Insufficient/);
  assert.match(await attempt(user, 'update_category', { category_id: mine.id, name: 'x' }) ?? '', /Insufficient/);
  const missing = await attempt(user, 'update_channel', { channel_id: 'missing', name: 'x' });
  assert.equal(await attempt(user, 'update_channel', { channel_id: secret.id, name: 'x' }), missing);
  assert.equal(await attempt(user, 'update_category', { category_id: hidden.id, name: 'x' }), await attempt(user, 'update_category', { category_id: 'missing', name: 'x' }));
  user.clear();
  await user.send('get_slowmode', { channel_id: secret.id });
  await user.send('get_slowmode', { channel_id: 'missing' });
  assert.deepEqual(user.messages, []);

  assert.equal(await attempt(manager, 'update_channel', { channel_id: id, name: 'ok' }), undefined);
  assert.equal(await attempt(manager, 'update_category', { category_id: mine.id, name: 'Still mine' }), undefined);
  assert.match(await attempt(manager, 'update_channel', { channel_id: id, category_id: other.id }) ?? '', /Insufficient/);
  assert.match(await attempt(manager, 'update_channel', { channel_id: id, category_id: hidden.id }) ?? '', /Category not found/);
  assert.match(await attempt(manager, 'update_channel', { channel_id: id, category_id: null }) ?? '', /Insufficient/);
  assert.equal((await get(id)).category_id, mine.id);
  manager.leave(); user.leave();
});

test('slowmode makes members wait, whatever way they post', async () => {
  const [user, fast] = [await s.member('Chatty'), await s.member('Exempt')];
  await s.grant(fast.id, ['bypass_slowmode']);
  const { id } = await s.channel();
  const post = (c: Member, content = 'hi') => attempt(c, 'send_message', { channel_id: id, content });
  const age = (ms: number) => s.database.db.run('UPDATE channel_slowmode SET posted_at = posted_at - ? WHERE channel_id = ?', [ms, id]);
  assert.equal(await post(user), undefined);
  assert.equal(await post(user), undefined);
  await s.models.updateChannel(id, { slowmode_seconds: 60 });

  // Of several messages at the same moment, one gets through.
  user.clear();
  await Promise.all(Array.from({ length: 5 }, (_, i) => user.send('send_message', { channel_id: id, content: `at once ${i}` })));
  assert.equal(user.messages.filter(({ type }) => type === 'new_message').length, 1);
  assert.equal(user.messages.filter(({ type }) => type === 'error').length, 4);
  assert.match(await post(user) ?? '', /^Slowmode is on\. You can write again in 60 seconds|1 minute$/);
  assert.match(await attempt(user, 'begin_file_upload', { channel_id: id, file_name: 'a.txt', size_bytes: 1 }) ?? '', /Slowmode/);
  await user.send('get_slowmode', { channel_id: id });
  const { remaining_ms } = user.last('slowmode_state');
  assert.ok(remaining_ms > 50_000 && remaining_ms <= 60_000, String(remaining_ms));
  assert.equal(await post(fast), undefined);
  assert.equal(await post(fast), undefined);

  // Deleting the message does not help. The time is stored, so a restart does not either.
  await s.database.db.run('DELETE FROM messages WHERE channel_id = ?', [id]);
  assert.match(await post(user) ?? '', /Slowmode/);
  await age(61_000);
  assert.equal(await post(user), undefined);
  assert.match(await post(user) ?? '', /Slowmode/);

  // An upload counts once, when it is posted.
  await age(61_000);
  const [first, second] = [await s.upload(user, id, 'a.txt', 'one'), await s.upload(user, id, 'b.txt', 'two')];
  await user.send('complete_file_upload', { upload_ids: [first, second], content: 'files' });
  assert.ok(user.last('file_upload_completed'), JSON.stringify(user.last('error')));
  assert.match(await post(user) ?? '', /Slowmode/);

  // A clock that was wrong does not lock anybody out.
  await age(-10 * 24 * 60 * 60 * 1000);
  assert.equal(await post(user), undefined);

  await s.models.updateChannel(id, { slowmode_seconds: 0 });
  assert.equal(await s.database.prisma.channel_slowmode.count({ where: { channel_id: id } }), 0);
  assert.equal(await post(user), undefined);
  await s.models.updateChannel(id, { slowmode_seconds: 5 });
  await post(user);
  await s.models.deleteChannel(id);
  assert.equal(await s.database.prisma.channel_slowmode.count({ where: { channel_id: id } }), 0);
  user.leave(); fast.leave();
});

test('a refused message does not start the waiting time', async () => {
  const user = await s.member('Unlucky');
  const { id } = await s.channel();
  await s.models.updateChannel(id, { slowmode_seconds: 3600 });
  assert.match(await attempt(user, 'send_message', { channel_id: id, content: 'x', reply_to_message_id: 'gone' }) ?? '', /Reply target/);
  assert.equal(await attempt(user, 'send_message', { channel_id: id, content: 'x' }), undefined);
  assert.match(await attempt(user, 'send_message', { channel_id: id, content: 'x' }) ?? '', /1 hour$/);
  user.leave();
});

test('channels can become private, open again, and follow their category', async () => {
  const [manager, user, admin] = [await s.member('Private manager'), await s.member('Outside'), await s.member('Root')];
  await s.makeAdmin(admin.id);
  await s.grant(manager.id, ['manage_channels']);
  const category = await s.models.createCategory('Area', 9);
  const { id } = await s.channel('text', category.id);
  await user.send('get_channels', {});
  await settled();
  const target = { target_type: 'channel', target_id: id };
  const sees = async (c: Member) => { await c.send('get_channels', {}); return c.last('channels_list').channels.some((entry: any) => entry.id === id); };

  user.clear();
  assert.equal(await attempt(manager, 'set_private', { ...target, private: true }), undefined);
  assert.deepEqual(user.last('channel_deleted'), { channel_id: id });
  assert.deepEqual([await sees(manager), await sees(user)], [true, false], 'whoever hides it still sees it');
  assert.equal(manager.last('permission_overrides').overrides.length, 2);

  assert.equal(await attempt(manager, 'set_private', { ...target, private: false }), undefined);
  assert.equal(await sees(user), true);
  assert.equal(await attempt(admin, 'set_private', { ...target, private: true }), undefined);
  assert.ok(!admin.last('permission_overrides').overrides.some((entry: any) => entry.subject_id === admin.id), 'admins need no exception');
  // The manager cannot touch the exception of somebody at their own height: themselves.
  assert.match(await attempt(manager, 'sync_permission_overrides', { channel_id: id }) ?? '', /below your highest role/);
  assert.equal(await attempt(admin, 'sync_permission_overrides', { channel_id: id }), undefined);
  assert.deepEqual(admin.last('permission_overrides').overrides, []);
  assert.equal(await sees(user), true);

  // In a hidden category, a channel opens with an exception.
  assert.equal(await attempt(admin, 'set_private', { target_type: 'category', target_id: category.id, private: true }), undefined);
  assert.equal(await sees(user), false);
  assert.equal(await attempt(admin, 'set_private', { ...target, private: false }), undefined);
  assert.equal(admin.last('permission_overrides').inherited.length, 1);
  assert.equal(await sees(user), true);

  assert.match(await attempt(admin, 'set_private', { ...target, private: 'yes' }) ?? '', /Invalid/);
  assert.match(await attempt(user, 'set_private', { ...target, private: true }) ?? '', /Insufficient/);
  assert.match(await attempt(admin, 'sync_permission_overrides', { channel_id: (await s.channel()).id }) ?? '', /not in a category/);
  assert.match(await attempt(admin, 'sync_permission_overrides', null) ?? '', /Channel not found/);
  manager.leave(); user.leave(); admin.leave();
});

test('nobody locks themselves out of what they manage', async () => {
  const manager = await s.member('Careless');
  const low = await s.models.createServerRole({ serverId: s.serverId, name: 'Low', color: null, permissions: ['manage_channels'], position: 1 });
  const high = await s.models.createServerRole({ serverId: s.serverId, name: 'High', color: null, permissions: [], position: 50 });
  await s.models.setUserServerRoles(s.serverId, manager.id, [low.id, high.id]);
  const { id } = await s.channel();
  const set = (subject_id: string, deny: string[]) =>
    attempt(manager, 'set_permission_override', { target_type: 'channel', target_id: id, subject_type: 'role', subject_id, allow: [], deny });
  assert.match(await set(low.id, ['manage_channels']) ?? '', /no longer see or manage/);
  assert.match(await set(everyone, ['view_channel']) ?? '', /no longer see or manage/);
  assert.equal(await set(everyone, ['send_messages']), undefined);
  assert.equal((await s.models.getPermissionOverrides('channel', id)).length, 1);
  manager.leave();
});

test('permissions are explained to those who may manage them, for channels they can see', async () => {
  const [boss, manager, user] = [await s.member('Role boss'), await s.member('Channel boss'), await s.member('Subject')];
  await s.grant(boss.id, ['manage_roles']);
  const helper = await s.grant(user.id, ['manage_messages']);
  const category = await s.models.createCategory('Explained', 10);
  const { id } = await s.channel('text', category.id);
  const secret = await s.channel();
  await setOverride(id, manager.id, ['manage_channels'], [], 'channel', 'member');
  await setOverride(category.id, helper.id, ['mention_everyone'], ['add_reactions'], 'category');
  await setOverride(id, user.id, [], ['send_messages'], 'channel', 'member');
  await setOverride(secret.id, everyone, [], ['view_channel']);
  await setOverride(secret.id, user.id, ['view_channel'], [], 'channel', 'member');

  for (const asker of [boss, manager]) {
    assert.equal(await attempt(asker, 'explain_permissions', { user_id: user.id, channel_id: id }), undefined);
    const reasons = new Map<string, any>(asker.last('permission_explanation').reasons.map((entry: any) => [entry.permission, entry]));
    assert.deepEqual(reasons.get('manage_messages'), { permission: 'manage_messages', granted: true, by: 'roles', roleIds: [helper.id] });
    assert.deepEqual(reasons.get('mention_everyone'), { permission: 'mention_everyone', granted: true, by: 'override', target_type: 'category', subject_type: 'role', subjectIds: [helper.id] });
    assert.equal(reasons.get('add_reactions').granted, false);
    assert.deepEqual(reasons.get('send_messages'), { permission: 'send_messages', granted: false, by: 'override', target_type: 'channel', subject_type: 'member', subjectIds: [user.id] });
  }
  assert.match(await attempt(user, 'explain_permissions', { user_id: boss.id, channel_id: id }) ?? '', /Insufficient/);
  const missing = await attempt(boss, 'explain_permissions', { user_id: user.id, channel_id: 'missing' });
  assert.equal(await attempt(boss, 'explain_permissions', { user_id: user.id, channel_id: secret.id }), missing);
  assert.equal(await attempt(boss, 'explain_permissions', { user_id: 'missing', channel_id: id }), 'User not found');
  assert.equal(await attempt(boss, 'explain_permissions', null), missing);
  boss.leave(); manager.leave(); user.leave();
});

test('viewing as a role shows less, never more, and follows changes', async () => {
  const [boss, user] = [await s.member('Viewer'), await s.member('No viewer')];
  const staff = await s.models.createServerRole({ serverId: s.serverId, name: 'Staff', color: null, permissions: ['manage_channels'] });
  const own = await s.grant(boss.id, ['manage_roles']);
  const [open, staffOnly, bossOnly, hidden] = [await s.channel(), await s.channel(), await s.channel(), await s.channel()];
  for (const { id } of [staffOnly, bossOnly, hidden]) await setOverride(id, everyone, [], ['view_channel']);
  await setOverride(staffOnly.id, staff.id, ['view_channel'], []);
  await setOverride(staffOnly.id, own.id, ['view_channel'], []);
  await setOverride(bossOnly.id, own.id, ['view_channel'], []);
  await setOverride(hidden.id, staff.id, ['view_channel'], []);
  await boss.send('get_channels', {});
  const preview = () => boss.last('role_preview');
  const can = (id: string, permission: string) => { const { sets, channels } = preview().permissions; return sets[channels[id]]?.includes(permission); };

  assert.equal(await attempt(boss, 'preview_roles', { role_ids: [everyone] }), undefined);
  assert.deepEqual([open, staffOnly, bossOnly].map(({ id }) => can(id, 'view_channel')), [true, undefined, undefined]);
  assert.equal(await attempt(boss, 'preview_roles', { role_ids: [staff.id] }), undefined);
  assert.deepEqual([open, staffOnly, bossOnly].map(({ id }) => can(id, 'view_channel')), [true, true, undefined]);
  assert.equal(can(open.id, 'manage_channels'), true);
  assert.ok(!JSON.stringify(boss.messages).includes(hidden.id), 'a channel the viewer cannot see stays unknown');
  assert.match(await attempt(boss, 'update_channel', { channel_id: open.id, name: 'x' }) ?? '', /Insufficient/, 'it grants nothing');

  // A change that only concerns the role still reaches the viewer.
  await settled();
  boss.clear();
  await setOverride(open.id, staff.id, [], ['send_messages']);
  await settled();
  assert.equal(can(open.id, 'send_messages'), false);
  assert.equal(boss.last('channel_permissions'), undefined);

  await s.models.deleteServerRole(s.serverId, staff.id);
  await settled();
  assert.deepEqual(preview(), { role_ids: [], permissions: null });
  boss.clear();
  await setOverride(open.id, everyone, [], ['send_messages']);
  await settled();
  assert.equal(preview(), undefined, 'it ended');

  await attempt(boss, 'preview_roles', { role_ids: [everyone] });
  await s.models.setUserServerRoles(s.serverId, boss.id, []);
  await settled();
  assert.deepEqual(preview(), { role_ids: [], permissions: null }, 'it ends with the right');
  assert.match(await attempt(user, 'preview_roles', { role_ids: [everyone] }) ?? '', /Insufficient/);
  assert.equal(user.last('role_preview'), undefined);
  assert.match(await attempt(user, 'preview_roles', { role_ids: Array(101).fill('x') }) ?? '', /Too many/);
  boss.leave(); user.leave();
});

test('role managers change only what they have, and roles keep the rest', async () => {
  const [manager, user] = [await s.member('Role manager'), await s.member('Promoted')];
  const strong = await s.models.createServerRole({ serverId: s.serverId, name: 'Strong', color: '#112233', permissions: ['ban_members'] });
  const weak = await s.models.createServerRole({ serverId: s.serverId, name: 'Weak', color: null, permissions: [] });
  await s.models.setUserServerRoles(s.serverId, user.id, [strong.id]);
  await s.grant(manager.id, ['manage_roles', 'kick_members']);
  audit.length = 0;
  const save = (permissions: string[], name = 'Strong') => attempt(manager, 'update_server_role', { serverId: s.serverId, roleId: strong.id, name, permissions });
  assert.equal(await save(['kick_members', 'ban_members'], 'Stronger'), undefined);
  assert.match(await save(['kick_members']) ?? '', /only change permissions you already have/, 'they cannot take away what they do not have');
  assert.match(await save(['kick_members', 'ban_members', 'manage_storage_settings']) ?? '', /only change permissions/);
  const role = (await s.models.getServerRoleById(s.serverId, strong.id))!;
  assert.deepEqual([role.name, role.color, role.permissions], ['Stronger', '#112233', ['kick_members', 'ban_members']]);
  assert.deepEqual(audit.map(({ action, details }) => [action, details]), [['role.update', { name: { from: 'Strong', to: 'Stronger' }, added: ['kick_members'] }]]);

  const assign = (roleIds: string[]) => attempt(manager, 'assign_member_roles', { serverId: s.serverId, userId: user.id, roleIds });
  assert.equal(await assign([strong.id, weak.id]), undefined, 'a role the member already has is not given by them');
  assert.equal(audit.at(-1)!.action, 'member.roles');
  assert.equal(await assign([weak.id]), undefined);
  assert.match(await assign([strong.id]) ?? '', /only assign roles/);
  manager.leave(); user.leave();
});

test('an audit log that fails does not stop the change', async () => {
  const { setAuditWriter } = require('../src/audit') as typeof import('../src/audit');
  const admin = await s.member('Auditor');
  await s.makeAdmin(admin.id);
  const { id } = await s.channel();
  const { error } = console;
  console.error = () => {};
  setAuditWriter(async () => { throw new Error('disk full'); });
  assert.equal(await attempt(admin, 'delete_channel', { channel_id: id }), undefined);
  console.error = error;
  assert.equal(await s.models.getChannelById(id), undefined);
  admin.leave();
});
