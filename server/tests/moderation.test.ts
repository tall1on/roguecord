import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { getHighestRolePosition } from '../src/permissions';
import { startServer, type TestServer } from './harness';

let s: TestServer;
type Member = Awaited<ReturnType<TestServer['member']>>;
let everyone: string;
before(async () => {
  s = await startServer();
  everyone = (await s.models.getServerRoles(s.serverId)).find(({ key }) => key === 'all_users')!.id;
});

const access = () => require('../src/access') as typeof import('../src/access');
const settled = () => (require('../src/ws/features/accessSync') as typeof import('../src/ws/features/accessSync')).syncAccess();
const bansOf = async (c: Member, payload: object = {}) => { await c.send('get_bans', payload); return c.last('bans_list'); };
const auditOf = async (c: Member, payload: object = {}) => { await c.send('get_audit_log', payload); return c.last('audit_log'); };
const error = (c: Member) => c.last('error')?.message;
/** Tries to sign in and returns what the server says about bans. */
const knock = async (c: Member, ip = '192.0.2.77') => {
  const again = s.connect(ip);
  await again.send('auth:request', { username: 'Again', publicKey: 'ml-dsa-87:' + Buffer.from(c.pair.publicKey).toString('base64') });
  s.connectionManager.removeClient(again.client);
  return { banned: again.last('auth:banned'), challenged: !!again.last('auth:challenge') };
};
const leaveAll = (...members: Member[]) => { for (const member of members) member.leave(); };

test('a member in timeout loses everything but reading, everywhere, and gets it back', async () => {
  const [mod, user] = [await s.member('Mod'), await s.member('Loud')];
  await s.grant(user.id, ['manage_channels', 'kick_members', 'manage_nicknames']);
  await s.grant(mod.id, ['timeout_members']);
  const [text, voice, folder] = [await s.channel(), await s.channel('voice'), await s.channel('folder')];
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: folder.id, subject_type: 'member', subject_id: user.id, allow: ['manage_folder_files'], deny: [] });
  await user.send('send_message', { channel_id: text.id, content: 'https://example.com/a' });
  const { message } = user.last('new_message');
  await user.send('get_moderation_state', {});
  await mod.send('get_moderation_state', {});
  assert.deepEqual(user.last('moderation_state'), { own_timeout: null, timeouts: null, open_complaints: 0 });
  assert.deepEqual(mod.last('moderation_state').timeouts, []);

  const room = s.room(voice.id);
  await user.send('join_voice_channel', { channel_id: voice.id });
  assert.ok(room.peers.has(user.id));

  const before = Date.now();
  await mod.send('timeout_member', { targetUserId: user.id, duration_seconds: 600, reason: '  calm down ' });
  const applied = mod.last('moderation_action_applied');
  assert.equal(applied.actionType, 'timeout');
  const own = user.last('moderation_state').own_timeout;
  assert.equal(own.reason, 'calm down');
  assert.ok(own.until >= before + 600_000 && own.until <= Date.now() + 600_000);
  assert.ok(!JSON.stringify(user.last('moderation_state')).includes(mod.id), 'the member does not hear from whom it is');
  assert.deepEqual(mod.last('moderation_state').timeouts.map((entry: any) => [entry.user_id, entry.moderator_user_id]), [[user.id, mod.id]]);
  assert.ok(!room.peers.has(user.id), 'the call ends');
  assert.equal(user.last('voice_session_taken_over').reason, 'no_access');
  const sent = user.last('channel_permissions');
  assert.deepEqual(sent.sets[sent.channels[text.id]], ['view_channel', 'read_message_history']);

  for (const [type, payload] of [
    ['send_message', { channel_id: text.id, content: 'no' }],
    ['toggle_message_reaction', { channel_id: text.id, message_id: message.id, emoji: '👍' }],
    ['begin_file_upload', { kind: 'message_attachment', channel_id: text.id, file_name: 'a.txt', size_bytes: 1 }],
    ['begin_file_upload', { kind: 'folder_file', channel_id: folder.id, file_name: 'a.txt', size_bytes: 1 }],
    ['join_voice_channel', { channel_id: voice.id }],
    ['create_channel', { name: 'mine', type: 'text' }],
    ['kick_member', { targetUserId: mod.id }],
    ['set_nickname', { nickname: 'Other' }],
    ['remove_timeout', { targetUserId: user.id }]
  ] as const) {
    user.clear();
    await user.send(type, payload);
    assert.ok(error(user) ?? user.messages.length === 0, `${type}: ${JSON.stringify(user.messages)}`);
    assert.ok(!user.last('new_message') && !user.last('file_upload_ready') && !user.last('voice_channel_joined'), type);
  }
  await user.send('drive_track_create', { request_id: 'r1', name: 'Track' });
  assert.equal(user.last('drive_track_saved').error, 'You are timed out.');
  await user.send('get_messages', { channel_id: text.id });
  assert.equal(user.last('messages_list').messages.length, 1);
  assert.ok((await access().getAccess()).embedsLinksOf({ id: user.id }, text.id), 'old links keep their preview');
  assert.deepEqual((await access().getAccess()).explain(user.id, text.id)!.get('send_messages'), { granted: false, by: 'timeout' });

  await mod.send('remove_timeout', { targetUserId: user.id });
  assert.equal(user.last('moderation_state').own_timeout, null);
  await user.send('send_message', { channel_id: text.id, content: 'back' });
  assert.equal(user.last('new_message').message.content, 'back');
  mod.clear();
  await mod.send('remove_timeout', { targetUserId: user.id });
  assert.equal(error(mod), 'This member is not in a timeout');
  leaveAll(mod, user);
});

test('timeouts end on time, survive a restart and check their limits', async () => {
  const [mod, user, admin] = [await s.member('Mod2'), await s.member('Short'), await s.member('Boss')];
  await s.grant(mod.id, ['timeout_members']);
  await s.makeAdmin(admin.id);
  await user.send('get_moderation_state', {});
  for (const duration_seconds of [undefined, null, 0, 59, 60.5, '600', 28 * 86400 + 1, Infinity, -5, {}]) {
    mod.clear();
    await mod.send('timeout_member', { targetUserId: user.id, duration_seconds });
    assert.equal(error(mod), 'Timeouts can last from one minute to 28 days', String(duration_seconds));
  }
  for (const targetUserId of [admin.id, mod.id, (await s.models.getOrCreateSystemUser()).id, 'nobody', undefined, { a: 1 }]) {
    mod.clear();
    await mod.send('timeout_member', { targetUserId, duration_seconds: 60 });
    assert.ok(error(mod), String(targetUserId));
  }
  user.clear();
  await user.send('timeout_member', { targetUserId: mod.id, duration_seconds: 60 });
  assert.equal(error(user), 'Insufficient permissions');
  assert.equal((await access().getAccess()).timeouts.size, 0);

  // The longest one needs more than one timer. It must not end right away, as timers that are too long do.
  await mod.send('timeout_member', { targetUserId: user.id, duration_seconds: 28 * 86400 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok((await access().getAccess()).timeoutOf(user.id));

  // Like after a restart: only what is stored counts.
  await s.models.setMemberTimeout({ user_id: user.id, until: Date.now() + 400, reason: null, moderator_user_id: mod.id });
  access().invalidateAccess();
  await settled();
  assert.ok(user.last('moderation_state').own_timeout);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await settled();
  assert.equal(user.last('moderation_state').own_timeout, null, 'it ends by itself');
  assert.ok((await access().getAccess()).serverPermissions(user.id).has('change_nickname'));

  await s.models.setMemberTimeout({ user_id: user.id, until: Date.now() + 60_000, reason: null, moderator_user_id: mod.id });
  await s.makeAdmin(user.id);
  assert.equal((await access().getAccess()).timeoutOf(user.id), null, 'admins are immune');
  leaveAll(mod, user, admin);
});

test('bans can end by themselves, are listed, searched and lifted', async () => {
  const [mod, plain, first, second] = [await s.member('Judge'), await s.member('Plain'), await s.member('Rude One', '198.51.100.8'), await s.member('Äpfel', '198.51.100.9')];
  await s.grant(mod.id, ['ban_members']);
  await plain.send('get_bans', {});
  assert.equal(error(plain), 'Insufficient permissions');
  for (const duration_seconds of [0, 59, '60', 1e12, NaN]) {
    mod.clear();
    await mod.send('ban_member', { targetUserId: first.id, duration_seconds });
    if (Number.isNaN(duration_seconds)) continue; // JSON has no NaN, it arrives as null.
    assert.equal(error(mod), 'Bans can last from one minute to five years');
  }
  assert.equal((await bansOf(mod)).total, 1, 'without a length it is for good');
  await mod.send('unban_member', { ban_id: mod.last('bans_list').bans[0].id });
  assert.ok((await knock(first)).challenged);

  await mod.send('ban_member', { targetUserId: first.id, reason: 'Spam', duration_seconds: 3600, blacklistIp: true });
  await mod.send('ban_member', { targetUserId: second.id, reason: 'x'.repeat(600) });
  assert.equal(second.last('moderation_action_enforced').reason.length, 512);
  assert.ok(!('targetIp' in mod.last('moderation_action_applied')), 'the address needs its own right');
  assert.ok(!JSON.stringify(plain.messages).includes('Spam'), 'others do not hear why');
  const { banned } = await knock(first);
  assert.equal(banned.reason, 'Spam');
  assert.ok(Math.abs(banned.expiresAt - Date.now() - 3_600_000) < 10_000);
  assert.equal((await knock(second)).banned.expiresAt, null);
  assert.ok((await knock(mod, '198.51.100.8')).banned, 'the address is banned too');

  let list = await bansOf(mod);
  assert.deepEqual(list.bans.map((ban: any) => [ban.username, ban.identity, ban.by_ip, ban.ip, ban.moderator_name, ban.can_lift]),
    [['Äpfel', true, false, null, 'Judge', true], ['Rude One', true, true, null, 'Judge', true]]);
  assert.ok(!JSON.stringify(list).includes('198.51.100'));
  assert.equal((await bansOf(mod, { query: '198.51' })).total, 0);
  assert.equal((await bansOf(mod, { query: 'äpf' })).total, 1);
  assert.equal((await bansOf(mod, { query: 'spam' })).total, 1);
  await s.grant(mod.id, ['ban_members', 'view_member_ips']);
  assert.equal((await bansOf(mod, { query: '198.51' })).bans[0].ip, '198.51.100.8');

  // Ends without anybody doing something.
  await s.database.db.run('UPDATE ban_rules SET expires_at = ? WHERE target_user_id = ?', [Date.now() - 1, first.id]);
  assert.ok((await knock(first, '198.51.100.8')).challenged);
  list = await bansOf(mod);
  assert.equal(list.total, 1);

  await plain.send('unban_member', { ban_id: list.bans[0].id });
  assert.ok((await knock(second)).banned);
  mod.clear();
  await mod.send('unban_member', { ban_id: list.bans[0].id });
  assert.equal(mod.last('member_unbanned').ban_id, list.bans[0].id);
  assert.ok(mod.last('bans_changed'));
  const back = await s.member('Äpfel', undefined, second.pair);
  assert.equal(back.id, second.id, 'the account is the same as before');
  mod.clear();
  await mod.send('unban_member', { ban_id: list.bans[0].id });
  assert.equal(error(mod), 'This ban is already gone');
  leaveAll(mod, plain, first, second, back);
});

test('a ban of somebody offline ends completely when it is lifted, and kicks of them still arrive', async () => {
  const [mod, user] = [await s.member('Offline mod'), await s.member('Away')];
  await s.grant(mod.id, ['ban_members', 'kick_members']);
  user.leave();
  await mod.send('ban_member', { targetUserId: user.id });
  await mod.send('unban_member', { ban_id: (await bansOf(mod)).bans[0].id });
  const back = await s.member('Away', undefined, user.pair);
  assert.equal(back.last('moderation_action_enforced'), undefined);
  back.leave();
  await mod.send('kick_member', { targetUserId: user.id, reason: 'Bye' });
  await assert.rejects(s.member('Away', undefined, user.pair));
  leaveAll(mod);
});

test('kick and ban are separate rights and respect the hierarchy', async () => {
  const [low, high, victim] = [await s.member('Low'), await s.member('High'), await s.member('Victim')];
  await s.grant(low.id, ['kick_members']);
  const role = await s.grant(high.id, ['ban_members']);
  for (const [who, type, target, message] of [
    [low, 'ban_member', victim, 'Insufficient permissions'], [high, 'kick_member', victim, 'Insufficient permissions'],
    [low, 'kick_member', high, 'You can only moderate members below your highest role'], [low, 'unban_member', victim, 'Insufficient permissions'],
    [victim, 'kick_member', low, 'Insufficient permissions'], [low, 'timeout_member', victim, 'Insufficient permissions']
  ] as const) {
    who.clear();
    await who.send(type, { targetUserId: target.id, ban_id: 'x', duration_seconds: 60 });
    assert.equal(error(who), message, `${type} by ${who.id}`);
  }
  assert.ok(role.position >= getHighestRolePosition(await s.models.getUserServerRoles(s.serverId, low.id)));
  // Somebody who was banned cannot be let back in by a lower moderator.
  await s.models.setUserServerRoles(s.serverId, low.id, [(await s.grant(victim.id, ['ban_members'])).id]);
  await s.models.setUserServerRoles(s.serverId, victim.id, []);
  await s.grant(high.id, ['ban_members']);
  await s.models.createBanRule({ targetUserId: high.id, blacklistIdentity: true, blacklistIp: false, moderatorUserId: victim.id });
  const ban = (await bansOf(low)).bans.find((entry: any) => entry.user_id === high.id);
  assert.equal(ban.can_lift, false);
  await low.send('unban_member', { ban_id: ban.id });
  assert.equal(error(low), 'You can only moderate members below your highest role');
  leaveAll(low, high, victim);
});

test('the address of a member reaches whoever got the right while connected', async () => {
  const [mod, user] = [await s.member('Curious'), await s.member('Elsewhere', '203.0.113.5')];
  await mod.send('get_member_ip', { user_id: user.id });
  assert.equal(mod.last('member_ip'), undefined);
  await s.grant(mod.id, ['view_member_ips']);
  await mod.send('get_member_ip', { user_id: user.id });
  assert.deepEqual(mod.last('member_ip'), { user_id: user.id, ip: '203.0.113.5' });
  leaveAll(mod, user);
});

test('nicknames show wherever the name was and never become the account name', async () => {
  const [mod, user, other] = [await s.member('Manager'), await s.member('Robert'), await s.member('Watcher')];
  await s.grant(mod.id, ['manage_nicknames']);
  const { id } = await s.channel();
  await user.send('set_nickname', { nickname: '  Bob\u202e \n the\u200b  Builder ' });
  assert.deepEqual(user.last('nickname_updated'), { user_id: user.id, nickname: 'Bob the Builder' });
  const seen = other.last('user_updated').user;
  assert.deepEqual([seen.username, seen.account_name, seen.nickname], ['Bob the Builder', 'Robert', 'Bob the Builder']);

  await user.send('send_message', { channel_id: id, content: 'hi' });
  const { message } = other.last('new_message');
  assert.equal(message.user.username, 'Bob the Builder');
  await other.send('send_message', { channel_id: id, content: 're', reply_to_message_id: message.id });
  assert.equal(other.last('new_message').message.reply_to_message.user.username, 'Bob the Builder');
  await other.send('get_messages', { channel_id: id });
  const listed = other.last('messages_list').messages;
  assert.deepEqual([listed[0].user.username, listed[1].reply_to_message.user.username], ['Bob the Builder', 'Bob the Builder']);
  const voice = await s.channel('voice');
  s.room(voice.id);
  await user.send('join_voice_channel', { channel_id: voice.id });
  assert.equal(other.last('user_joined_voice').user.username, 'Bob the Builder');

  // Signing in again, as every client does with the name it has saved.
  const again = await s.member('Robert', undefined, user.pair);
  assert.equal(again.last('authenticated').user.username, 'Robert', 'clients save this one');
  assert.equal(again.last('member_list').members.find((member: any) => member.id === user.id).username, 'Bob the Builder');
  const renamed = await s.member('Bob the Builder', undefined, user.pair);
  assert.equal((await s.models.getUserById(user.id))!.account_name, 'Bob the Builder', 'the account can take the name of the nickname');

  await mod.send('set_nickname', { user_id: user.id, nickname: 'Renamed' });
  assert.equal(other.last('user_updated').user.username, 'Renamed');
  await mod.send('set_nickname', { user_id: user.id, nickname: '' });
  assert.equal(other.last('user_updated').user.nickname, null);
  for (const [who, payload] of [
    [other, { user_id: user.id, nickname: 'x' }], [mod, { user_id: 'nobody', nickname: 'x' }], [mod, { user_id: user.id, nickname: 'x'.repeat(33) }],
    [user, { nickname: 5 }], [user, { nickname: {} }], [user, {}], [user, { nickname: '\u200d' }], [mod, { user_id: (await s.models.getOrCreateSystemUser()).id, nickname: 'x' }]
  ] as [Member, object][]) {
    who.clear();
    await who.send('set_nickname', payload);
    assert.ok(error(who), JSON.stringify(payload));
    assert.equal(who.last('nickname_updated'), undefined);
  }
  await s.grant(other.id, []);
  mod.clear();
  await mod.send('set_nickname', { user_id: other.id, nickname: 'x' });
  assert.equal(error(mod), 'You can only moderate members below your highest role');

  for (let i = 0; i < 8; i++) await user.send('set_nickname', { nickname: `Name ${i}` });
  assert.match(error(user), /too often/);
  await s.models.updateServerRole({ serverId: s.serverId, roleId: everyone, name: 'User', color: null, permissions: ['view_channel'] });
  await other.send('set_nickname', { nickname: 'Mine' });
  assert.equal(error(other), 'You cannot change your nickname on this server');
  await s.models.updateServerRole({ serverId: s.serverId, roleId: everyone, name: 'User', color: null, permissions: [...require('../src/permissions').DEFAULT_MEMBER_PERMISSIONS] });
  leaveAll(mod, user, other, again, renamed);
});

test('complaints reach moderators only, and never tell the reported member anything', async () => {
  const [reporter, bad, mod, admin] = [await s.member('Reporter'), await s.member('Bad'), await s.member('Helper'), await s.member('Admin')];
  await s.grant(bad.id, ['timeout_members', 'view_audit_log']);
  await s.grant(mod.id, ['kick_members']);
  await s.makeAdmin(admin.id);
  const secret = await s.channel();
  for (const [id, allow, deny] of [[everyone, [], ['view_channel']]] as const) {
    await s.models.setPermissionOverride({ target_type: 'channel', target_id: secret.id, subject_type: 'role', subject_id: id, allow: [...allow], deny: [...deny] });
  }
  for (const id of [reporter.id, bad.id]) await s.models.setPermissionOverride({ target_type: 'channel', target_id: secret.id, subject_type: 'member', subject_id: id, allow: ['view_channel'], deny: [] });
  for (const c of [bad, mod, admin, reporter]) await c.send('get_moderation_state', {});
  const base = mod.last('moderation_state').open_complaints;
  const message = await s.models.createMessage(secret.id, bad.id, 'an insult');
  bad.clear();

  await reporter.send('report_member', { message_id: message.id, user_id: mod.id, reason: 'Insult' });
  assert.deepEqual(reporter.last('complaint_sent'), { user_id: bad.id }, 'the author comes from the message');
  await reporter.send('report_member', { user_id: bad.id, reason: 'Again' });
  assert.match(error(reporter), /already reported/);
  assert.equal(mod.last('moderation_state').open_complaints, base + 1);
  assert.deepEqual(bad.messages, [], 'not even that something changed');
  await bad.send('get_complaints', {});
  assert.ok(!JSON.stringify(bad.messages).includes(reporter.id));

  await s.models.deleteMessageById(message.id);
  await admin.send('get_complaints', {});
  const [complaint] = admin.last('complaints_list').complaints;
  assert.deepEqual([complaint.message.content, complaint.message.exists, complaint.reporter.name, complaint.target.id], ['an insult', false, 'Reporter', bad.id]);
  await mod.send('get_complaints', {});
  assert.equal(mod.last('complaints_list').complaints[0].id, complaint.id);
  assert.ok(!JSON.stringify(mod.messages).includes(secret.id), 'the channel stays hidden');

  for (const [who, type, payload] of [
    [reporter, 'get_complaints', {}], [reporter, 'close_complaint', { complaint_id: complaint.id, status: 'dismissed' }],
    [bad, 'close_complaint', { complaint_id: complaint.id, status: 'dismissed' }], [mod, 'close_complaint', { complaint_id: complaint.id, status: 'open' }],
    [mod, 'close_complaint', { complaint_id: 'x', status: 'resolved' }], [reporter, 'report_member', { user_id: reporter.id, reason: 'me' }],
    [reporter, 'report_member', { user_id: mod.id, reason: '  ' }], [reporter, 'report_member', { user_id: mod.id }], [reporter, 'report_member', {}],
    [mod, 'report_member', { message_id: (await s.models.createMessage(secret.id, bad.id, 'other')).id, reason: 'guess' }]
  ] as [Member, string, object][]) {
    who.clear();
    await who.send(type, payload);
    assert.ok(error(who), `${type} ${JSON.stringify(payload)}`);
  }
  await mod.send('close_complaint', { complaint_id: complaint.id, status: 'dismissed' });
  assert.equal(mod.last('complaint_closed').status, 'dismissed');
  assert.equal(mod.last('moderation_state').open_complaints, base);
  await admin.send('close_complaint', { complaint_id: complaint.id, status: 'resolved' });
  assert.match(error(admin), /already dealt/);
  await admin.send('get_complaints', { closed: true });
  assert.equal(admin.last('complaints_list').complaints[0].handler_name, 'Helper');
  assert.equal((await auditOf(admin, { action: 'complaint.' })).entries[0].target_id, bad.id);
  assert.deepEqual((await auditOf(bad, { action: 'complaint.' })).entries, []);

  const targets = [];
  for (let i = 0; i < 10; i++) targets.push(await s.models.createUser(`T${i}`, `key-${i}`));
  // One was sent before, so nine are left. All at once, as a script would do it.
  await Promise.all(targets.map(({ id }) => reporter.send('report_member', { user_id: id, reason: 'spam' })));
  assert.equal(reporter.messages.filter(({ type }) => type === 'complaint_sent').length, 9);
  assert.match(error(reporter), /too often/);
  leaveAll(reporter, bad, mod, admin);
});

test('the audit log says who did what, without secrets and without hidden channels', async () => {
  const { recordAudit } = require('../src/audit') as typeof import('../src/audit');
  const [admin, reader, user] = [await s.member('Chief'), await s.member('Auditor'), await s.member('Subject')];
  await s.makeAdmin(admin.id);
  await user.send('get_audit_log', {});
  assert.equal(error(user), 'Insufficient permissions');
  await s.grant(reader.id, ['view_audit_log']);
  await admin.send('timeout_member', { targetUserId: user.id, duration_seconds: 60, reason: 'Noise' });
  await admin.send('set_nickname', { user_id: user.id, nickname: 'Quiet' });
  let log = await auditOf(reader, { member_id: user.id, request_id: 'q1' });
  assert.equal(log.request_id, 'q1');
  assert.deepEqual(log.entries.map((entry: any) => [entry.action, entry.actor_name, entry.target_id]),
    [['member.nickname', 'Chief', user.id], ['member.timeout', 'Chief', user.id]]);
  assert.equal(log.entries[1].reason, 'Noise');
  assert.ok(log.actions.includes('member.timeout'));

  await recordAudit({ actorId: admin.id, action: 'key.create', details: { role: 'Helper', secretKey: 'hunter2', key: 'hunter2', nested: { password: 'hunter2', has_password: true } } });
  const [entry] = (await auditOf(reader, { action: 'key.create' })).entries;
  assert.ok(!JSON.stringify(entry).includes('hunter2'));
  assert.equal(entry.details.nested.has_password, true);

  const server = (await s.models.getServer())!;
  const settings = { serverId: s.serverId, title: 'New name', rulesChannelId: server.rulesChannelId, welcomeChannelId: server.welcomeChannelId };
  await admin.send('update_server_settings', settings);
  await admin.send('update_server_settings', settings);
  log = await auditOf(reader, { action: 'server.' });
  assert.deepEqual(log.entries.map((item: any) => item.details), [{ title: { from: server.title, to: 'New name' } }], 'saving without a change is no change');

  const hidden = await s.channel();
  await s.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  await recordAudit({ actorId: admin.id, action: 'channel.update', targetType: 'channel', targetId: hidden.id, targetName: hidden.name });
  await recordAudit({ actorId: admin.id, action: 'message.delete', targetType: 'message', targetId: 'm', details: { channel_id: hidden.id } });
  await recordAudit({ actorId: admin.id, action: 'voice.move', targetType: 'member', targetId: user.id, details: { to: hidden.name } });
  await recordAudit({ actorId: admin.id, action: 'channel.delete', targetType: 'channel', targetId: 'gone', targetName: 'was-secret', details: { name: 'was-secret' } });
  const seen = JSON.stringify(await auditOf(reader));
  assert.ok(!seen.includes(hidden.id) && !seen.includes(hidden.name) && !seen.includes('was-secret'));
  assert.ok(seen.includes('channel.delete'));
  assert.equal((await auditOf(admin, { action: 'channel.' })).entries.length, 2);

  for (let i = 0; i < 120; i++) await recordAudit({ actorId: admin.id, action: 'test.page', targetName: String(i) });
  const names: string[] = [];
  for (let before: number | undefined; ;) {
    const page = await auditOf(reader, { action: 'test.page', before });
    names.push(...page.entries.map((item: any) => item.target_name));
    if (!page.next) break;
    before = page.next;
  }
  assert.deepEqual(names, Array.from({ length: 120 }, (_, i) => String(119 - i)));
  assert.equal((await auditOf(reader, { action: { $ne: 1 }, member_id: 5, before: 'x' })).entries.length, 50, 'nonsense is ignored');

  await s.models.pruneAuditLog(Date.now(), 10);
  assert.equal((await auditOf(admin)).entries.length, 10);
  await s.models.pruneAuditLog(Date.now() + 91 * 86_400_000);
  assert.equal((await auditOf(admin)).entries.length, 0);
  leaveAll(admin, reader, user);
});
