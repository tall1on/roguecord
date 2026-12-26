import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { AuditEntry } from '../src/audit';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let old: Member;
let everyone = '';
let addresses = 0;
const audit: AuditEntry[] = [];

const save = async (what: 'rules' | 'questions' | 'welcome', settings: object, by = admin) => {
  by.clear();
  await by.send(`save_${what}_settings`, settings);
  assert.equal(by.last('error'), undefined, JSON.stringify(by.last('error')));
  return by.last(`${what}_settings`);
};
const raid = async (settings: object) => {
  admin.clear();
  await admin.send('save_raid_settings', { raid: { enabled: true, members: 2, seconds: 3600, reaction: 'pause', pause_minutes: 10, alert_channel_id: null, ...settings } });
  assert.equal(admin.last('error'), undefined, JSON.stringify(admin.last('error')));
};
const RULES_OFF = { enabled: false, rules: ['Be kind'] };
const WELCOME = { message_enabled: true, message: '', window_enabled: false, description: '', channels: [] };
/** Names of the roles a member has now, without that of everybody. */
const rolesOf = async (c: Member) => (await app.models.getUserServerRoles(app.serverId, c.id)).filter(({ key }) => key !== 'all_users').map(({ name }) => name).sort();
const state = async (c: Member) => {
  await c.send('get_community_state', {});
  return c.last('community_state');
};
const role = (name: string, permissions: string[] = []) => app.models.createServerRole({ serverId: app.serverId, name, color: null, permissions });
const snapshot = () => (require('../src/access') as typeof import('../src/access')).getAccess();

/** Somebody without an account, or with one that was removed. */
function newcomer(join?: object, pair = ml_dsa87.keygen(), username = 'new') {
  const publicKey = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
  const c = app.connect(`198.51.100.${++addresses}`);
  const request = async () => {
    await c.send('auth:request', { username, publicKey, join });
    return c.messages.at(-1);
  };
  const respond = async () => {
    const { challenge, serverId } = c.last('auth:challenge');
    const text = JSON.stringify(['roguecord:auth:v2', 'chat.example', serverId, challenge, publicKey]);
    await c.send('auth:response', { host: 'chat.example', signature: Buffer.from(ml_dsa87.sign(Buffer.from(text), pair.secretKey)).toString('hex') });
    return !!c.last('authenticated');
  };
  return { ...c, request, respond };
}

before(async () => {
  app = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
  old = await app.member('old');
  everyone = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!.id;
});
beforeEach(async () => {
  await save('rules', RULES_OFF);
  await save('questions', { enabled: false, questions: [] });
  await save('welcome', WELCOME);
  await raid({ enabled: false });
  await admin.send('pause_joining', { minutes: null });
  audit.length = 0;
  for (const c of [admin, old]) c.clear();
});

test('without any settings, nothing is different for new members', async () => {
  const c = await app.member('plain');
  assert.deepEqual(await state(c), { rules: null, questions: null, welcome: null });
  const { id } = await app.channel();
  await c.send('send_message', { channel_id: id, content: 'hi' });
  assert.equal(c.last('new_message').message.content, 'hi');
});

test('too many new members pause joining, for everybody but members and admins', async () => {
  const alerts = await app.channel();
  await raid({ alert_channel_id: alerts.id });
  const guests = [newcomer({}), newcomer({}), newcomer({}), newcomer({}), newcomer({})];
  // All of them got their challenge before anybody joined.
  for (const guest of guests) assert.equal((await guest.request()).type, 'auth:challenge');
  const joined = await Promise.all(guests.map(({ respond }) => respond()));
  assert.equal(joined.filter(Boolean).length, 2);
  const refused = guests[joined.indexOf(false)]!;
  assert.equal(refused.last('auth:join_required').reason, 'paused');
  assert.equal(admin.messages.filter(({ type, payload }) => type === 'new_message' && payload.message.channel_id === alerts.id).length, 1);
  assert.deepEqual(audit.filter(({ action }) => action.startsWith('raid.')).map(({ action }) => action), ['raid.update', 'raid.pause']);

  const late = newcomer({});
  assert.equal((await late.request()).payload.reason, 'paused');
  const simple = newcomer();
  assert.match((await simple.request()).payload.message, /not accept new members at the moment/);
  await admin.send('create_invite', { expires_in: null, max_uses: 1 });
  const { code, id } = admin.last('invite_created').invite;
  assert.equal((await newcomer({ code }).request()).payload.reason, 'paused');
  assert.equal((await app.models.getInvite(id))!.uses, 0);

  assert.ok(await app.member('old', undefined, old.pair), 'members come back');
  assert.ok(await app.member('admin', undefined, admin.pair));
  await app.models.setMustRejoin(admin.id, true);
  assert.ok(await app.member('admin', undefined, admin.pair), 'an admin always can');

  await admin.send('pause_joining', { minutes: null });
  assert.equal((await late.request()).type, 'auth:challenge');
  assert.equal(await late.respond(), true);
  await raid({ enabled: false });
});

test('an alert alone stops nobody and comes once', async () => {
  const alerts = await app.channel();
  await raid({ members: 1, reaction: 'alert', alert_channel_id: alerts.id });
  for (let i = 0; i < 4; i++) assert.ok(await app.member(`wave ${i}`));
  const posts = admin.messages.filter(({ type, payload }) => type === 'new_message' && payload.message.channel_id === alerts.id);
  assert.equal(posts.length, 1);
  assert.match(posts[0].payload.message.content, /More than 1 new member within 1 hour/);
});

test('joining can be paused by hand, and only managers hear of it', async () => {
  await state(admin);
  await state(old);
  admin.clear(); old.clear();
  await admin.send('pause_joining', { minutes: 5 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(admin.last('automod_settings').raid.paused_until > Date.now() + 290_000);
  assert.ok((await state(admin)).joining_paused_until > Date.now());
  assert.ok(!('joining_paused_until' in await state(old)));
  assert.equal((await newcomer({}).request()).payload.reason, 'paused');
  for (const minutes of [0, -1, 1.5, '5', undefined, 1e9]) {
    admin.clear();
    await admin.send('pause_joining', { minutes });
    assert.ok(admin.last('error'), String(minutes));
  }
});

test('new members accept the rules before they can do anything', async () => {
  const text = await app.channel();
  await save('rules', { enabled: true, rules: ['Be kind', ' ', 'No ads '] });
  const c = await app.member('newbie');
  assert.deepEqual((await state(c)).rules.rules, ['Be kind', 'No ads']);
  await c.send('get_moderation_state', {});
  assert.deepEqual(c.last('moderation_state'), { own_timeout: null, must_accept_rules: true, timeouts: null, open_complaints: null });
  for (const [type, payload] of [
    ['send_message', { channel_id: text.id, content: 'no' }], ['create_invite', { expires_in: null, max_uses: null }], ['set_nickname', { nickname: 'X' }],
    ['begin_file_upload', { kind: 'message_attachment', channel_id: text.id, file_name: 'a.txt', size_bytes: 1 }]
  ] as const) {
    c.clear();
    await c.send(type, payload);
    assert.ok(c.last('error'), type);
  }
  await c.send('drive_track_create', { request_id: 'r', name: 'Track' });
  assert.match(c.last('drive_track_saved').error, /Accept the rules/);
  assert.deepEqual((await snapshot()).explain(c.id, text.id)!.get('send_messages'), { granted: false, by: 'rules' });
  assert.ok((await snapshot()).can(c.id, text.id, 'read_message_history'));

  // Members from before and admins are not asked.
  assert.equal((await state(old)).rules, null);
  assert.equal((await state(admin)).rules, null);

  const { version } = (await state(c)).rules;
  await save('rules', { enabled: true, rules: ['Be very kind'] });
  assert.deepEqual(c.last('community_state').rules, { version: version + 1, rules: ['Be very kind'] });
  await c.send('accept_rules', { version });
  assert.match(c.last('error').message, /changed/);
  await c.send('accept_rules', { version: version + 1 });
  assert.equal(c.last('community_state').rules, null);
  assert.equal(c.last('moderation_state').must_accept_rules, undefined);
  await c.send('send_message', { channel_id: text.id, content: 'yes' });
  assert.equal(c.last('new_message').message.content, 'yes');
});

test('everybody can be asked again, which ends calls, and turning the rules off frees everybody', async () => {
  const voice = await app.channel('voice');
  const room = app.room(voice.id);
  await admin.send('ask_rules_again', {});
  assert.match(admin.last('error').message, /Turn on/);
  await save('rules', { enabled: true, rules: ['Be kind'] });
  await old.send('join_voice_channel', { channel_id: voice.id });
  assert.ok(room.peers.has(old.id));
  // Rights that only count in this channel do not help either.
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: voice.id, subject_type: 'member', subject_id: old.id, allow: ['manage_channels', 'speak'], deny: [] });
  await admin.send('ask_rules_again', {});
  assert.ok(admin.last('rules_asked_again'));
  assert.ok(!room.peers.has(old.id));
  assert.equal((await snapshot()).can(old.id, voice.id, 'manage_channels'), false);
  assert.equal((await snapshot()).can(admin.id, voice.id, 'speak'), true);
  await save('rules', RULES_OFF);
  assert.equal((await snapshot()).can(old.id, voice.id, 'speak'), true);
  await save('rules', { enabled: true, rules: ['Be kind'] });
  assert.equal((await snapshot()).can(old.id, voice.id, 'speak'), true);
  app.rooms.delete(voice.id);
});

test('roles of invites and privilege keys wait for the rules, except that of admins', async () => {
  await save('rules', { enabled: true, rules: ['Be kind'] });
  const mods = await role('Mods', ['manage_messages', 'kick_members']);
  const text = await app.channel();
  await admin.send('create_invite', { expires_in: null, max_uses: 1, role_ids: [mods.id] });
  const guest = newcomer({ code: admin.last('invite_created').invite.code });
  await guest.request();
  assert.equal(await guest.respond(), true);
  const id = guest.client.userId!;
  assert.deepEqual((await app.models.getUserServerRoles(app.serverId, id)).map(({ name }) => name).includes('Mods'), true);
  assert.equal((await snapshot()).can(id, text.id, 'manage_messages'), false);
  await guest.send('kick_member', { targetUserId: old.id });
  assert.ok(guest.last('error'));

  const keys = await role('Keys', ['manage_messages']);
  await admin.send('create_privilege_key', { role_id: keys.id, expires_in: null, max_uses: 1 });
  const second = await app.member('with key');
  await second.send('submit_admin_key', { key: admin.last('privilege_key_created').secret });
  assert.deepEqual(await rolesOf(second), ['Keys']);
  assert.equal((await snapshot()).can(second.id, text.id, 'manage_messages'), false);
  await second.send('accept_rules', { version: (await state(second)).rules.version });
  assert.equal((await snapshot()).can(second.id, text.id, 'manage_messages'), true);

  await app.makeAdmin(id);
  assert.equal((await snapshot()).can(id, text.id, 'manage_messages'), true);
  await app.models.deleteServerRole(app.serverId, mods.id);
});

test('answers give roles, and other answers take them away again', async () => {
  const [red, blue, extra] = [await role('Red'), await role('Blue'), await role('Extra')];
  const hidden = await app.channel();
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: red.id, allow: ['view_channel'], deny: [] });
  const { questions } = await save('questions', { enabled: true, questions: [
    { title: 'Color?', required: true, multiple: false, choices: [{ label: 'Red', role_ids: [red.id], channel_ids: [hidden.id] }, { label: 'Blue', role_ids: [blue.id] }] },
    { title: 'More?', multiple: true, choices: [{ label: 'Also red', role_ids: [red.id] }, { label: 'Nothing' }] }
  ] });
  const [[r, b], [alsoRed, nothing]] = questions.map(({ choices }: any) => choices.map(({ id }: any) => id));

  assert.equal((await state(old)).questions.pending, false);
  const c = await app.member('asked');
  await app.models.setUserServerRoles(app.serverId, c.id, [extra.id]);
  const asked = (await state(c)).questions;
  assert.equal(asked.pending, true);
  assert.ok(!JSON.stringify(asked).includes(hidden.id), 'nobody hears of a channel they cannot see');

  const answer = async (choice_ids: unknown) => {
    c.clear();
    await c.send('answer_questions', { choice_ids });
    return c.last('error')?.message;
  };
  assert.match(await answer([]), /needs an answer/);
  assert.match(await answer([r, b]), /only one answer/);
  assert.match(await answer([r, 'other']), /have changed/);
  assert.match(await answer([r, red.id]), /have changed/);
  assert.match(await answer('x'), /Invalid/);
  assert.match(await answer([{}, r]), /have changed/);
  await c.send('finish_step', { step: 'questions' });
  assert.match(c.last('error').message, /need an answer/);
  assert.deepEqual(await rolesOf(c), ['Extra']);

  assert.equal(await answer([r, alsoRed]), undefined);
  assert.deepEqual(await rolesOf(c), ['Extra', 'Red']);
  assert.ok(c.messages.some(({ type, payload }) => type === 'channel_created' && payload.channel.id === hidden.id));
  assert.deepEqual([c.last('community_state').questions.pending, new Set(c.last('community_state').questions.answers)], [false, new Set([r, alsoRed])]);
  assert.equal(await answer([b, alsoRed]), undefined);
  assert.deepEqual(await rolesOf(c), ['Blue', 'Extra', 'Red']);
  assert.equal(await answer([b, nothing]), undefined);
  assert.deepEqual(await rolesOf(c), ['Blue', 'Extra']);

  // A role that got more rights since is not given any more.
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: hidden.id, subject_type: 'role', subject_id: red.id, allow: ['view_channel', 'manage_messages'], deny: [] });
  assert.match(await answer([r]), /Red.*Manage messages/);
  assert.deepEqual(await rolesOf(c), ['Blue', 'Extra']);

  for (let i = 0; i < 10; i++) await answer([b]);
  assert.match(await answer([b]), /too often/);
});

test('questions wait for the rules', async () => {
  const red = await role('Early');
  const { questions } = await save('questions', { enabled: true, questions: [{ title: 'Q', choices: [{ label: 'A', role_ids: [red.id] }] }] });
  await save('rules', { enabled: true, rules: ['Be kind'] });
  const c = await app.member('impatient');
  await c.send('answer_questions', { choice_ids: [questions[0].choices[0].id] });
  assert.match(c.last('error').message, /Accept the rules/);
  assert.deepEqual(await rolesOf(c), []);
});

test('nobody can hand out power through a question', async () => {
  const moderators = await role('Moderators', ['kick_members']);
  const above = await role('Above');
  const admins = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'admin')!;
  const ask = async (by: Member, role_ids: unknown) => {
    by.clear();
    await by.send('save_questions_settings', { enabled: true, questions: [{ title: 'Q', choices: [{ label: 'A', role_ids }] }] });
    return by.last('error')?.message;
  };
  assert.match(await ask(admin, [moderators.id]), /Moderators.*Kick members/);
  assert.match(await ask(admin, [admins.id]), /cannot choose/);
  assert.match(await ask(admin, [everyone]), /cannot choose/);
  assert.match(await ask(admin, [above.id]), /below Moderators first/);
  assert.match(await ask(admin, ['missing']), /does not exist/);
  assert.match(await ask(admin, 'x'), /up to/);

  await app.models.deleteServerRole(app.serverId, moderators.id);
  const helper = await app.member('helper');
  const harmless = await role('Harmless');
  await app.grant(helper.id, ['manage_server_settings']);
  assert.match(await ask(helper, [harmless.id]), /cannot give the role Harmless/);
  assert.equal(await ask(helper, []), undefined);
  assert.match(helper.last('questions_settings').roles[harmless.id], /cannot give/);

  await old.send('save_questions_settings', { enabled: false, questions: [] });
  assert.match(old.last('error').message, /cannot change the settings/);
});

test('invalid questions are refused without an internal error', async () => {
  const good = { title: 'Q', choices: [{ label: 'A' }] };
  for (const questions of [null, 'x', [null], [{}], [{ title: 'x'.repeat(101), choices: [] }], [{ title: 'Q', choices: [] }], [{ title: 'Q', choices: [null] }],
    [{ title: 'Q', choices: [{ label: '' }] }], [{ title: 'Q', choices: [{ label: 'A', description: 5 }] }], [{ title: 'Q', choices: [{ label: 'A', channel_ids: {} }] }],
    Array(6).fill(good), [{ title: 'Q', choices: Array(16).fill({ label: 'A' }) }], []]) {
    admin.clear();
    await admin.send('save_questions_settings', { enabled: true, questions });
    assert.ok(admin.last('error') && admin.last('error').message !== 'Internal server error', JSON.stringify(questions));
  }
  // An id cannot be made up, and not be used twice.
  const { questions } = await save('questions', { enabled: true, questions: [{ ...good, id: 'mine', choices: [{ label: 'A', id: 'own' }] }] });
  assert.notEqual(questions[0].id, 'mine');
  const twice = await save('questions', { enabled: true, questions: [questions[0], questions[0]] });
  assert.equal(twice.questions[0].id, questions[0].id);
  assert.notEqual(twice.questions[1].choices[0].id, questions[0].choices[0].id);
});

test('the welcome message, its text and its switch', async () => {
  const channel = await app.channel();
  const server = (await app.models.getServer())!;
  await app.models.updateServerSettings(server.id, server.title, null, channel.id);
  const welcomes = () => admin.messages.filter(({ type, payload }) => type === 'new_message' && payload.message.channel_id === channel.id).map(({ payload }) => payload.message.content);
  await app.member('Anna');
  await save('welcome', { ...WELCOME, message: 'Hi {user}, this is {server}! {other}' });
  await app.member('*x* <@1> {server}');
  assert.deepEqual(welcomes(), [`Hi \\*x\\* \\<\\@1\\> \\{server\\}, this is ${server.title.replace(/[!-/:-@[-`{-~]/g, '\\$&')}! {other}`]);
  admin.clear();
  await save('welcome', { ...WELCOME, message: 'Welcome {user} to the server!' });
  assert.equal(admin.last('welcome_settings').message, null);
  await app.member('Ben');
  assert.deepEqual(welcomes(), ['Welcome Ben to the server!']);
  await save('welcome', { ...WELCOME, message_enabled: false });
  await app.member('Cleo');
  assert.deepEqual(welcomes(), []);
  await app.models.updateServerSettings(server.id, server.title, null, null as never);
});

test('the welcome window shows channels that the member can see, once', async () => {
  const [open, secret] = [await app.channel(), await app.channel()];
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: secret.id, subject_type: 'role', subject_id: everyone, allow: [], deny: ['view_channel'] });
  await save('welcome', { ...WELCOME, window_enabled: true, description: 'Hello', channels: [{ id: open.id, description: 'Start here' }, { id: secret.id }] });
  assert.equal((await state(old)).welcome, null);
  const c = await app.member('Dora');
  assert.deepEqual((await state(c)).welcome, { description: 'Hello', channels: [{ id: open.id, description: 'Start here' }] });
  await c.send('finish_step', { step: 'rules' });
  assert.ok(c.last('error'));
  await c.send('finish_step', { step: 'welcome' });
  assert.equal(c.last('community_state').welcome, null);

  // Whoever edits this without seeing one of the channels keeps it and does not hear of it.
  const helper = await app.member('Emil');
  await app.grant(helper.id, ['manage_server_settings']);
  const shown = await save('welcome', { ...WELCOME, window_enabled: true, description: 'Hello', channels: [{ id: open.id }] }, helper);
  assert.equal(shown.channels.length, 1);
  assert.equal((await app.models.welcomeSettings.load()).channels.length, 2);
  for (const settings of [{ description: 5 }, { channels: 'x' }, { channels: [{}] }, { channels: [null] }, { message: 'x'.repeat(501) }, { description: '' , channels: [] }]) {
    admin.clear();
    await save('welcome', WELCOME);
    await app.models.welcomeSettings.save({ ...(await app.models.welcomeSettings.load()), channels: [] });
    await admin.send('save_welcome_settings', { ...WELCOME, window_enabled: true, description: 'x', ...settings });
    assert.ok(admin.last('error') && admin.last('error').message !== 'Internal server error', JSON.stringify(settings));
  }
});

test('somebody who was removed and comes back is new again, and deleted accounts leave nothing', async () => {
  await save('rules', { enabled: true, rules: ['Be kind'] });
  await app.models.setMustRejoin(old.id, true);
  const back = await app.member('old', undefined, old.pair);
  assert.ok((await state(back)).rules);
  const count = async () => (await app.database.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM member_steps WHERE user_id = ?', [old.id]))!.count;
  assert.equal(await count(), 1);
  await app.database.db.run('DELETE FROM users WHERE id = ?', [old.id]);
  assert.equal(await count(), 0);
});
