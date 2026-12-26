import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import type { AuditEntry } from '../src/audit';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let editor: Member;
let member: Member;
const audit: AuditEntry[] = [];
const accounts = new Map<string, Member>();

before(async () => {
  app = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
  editor = await app.member('editor');
  await app.grant(editor.id, ['manage_automod']);
});
beforeEach(async (context) => {
  for (const { id } of await app.models.getAutomodRules()) await admin.send('delete_automod_rule', { id });
  // Rates and alerts are counted per member, so every test has its own.
  member = await app.member(`member of ${context.name}`.slice(0, 40));
  accounts.set(member.id, member);
  audit.length = 0;
  for (const c of [admin, editor, member]) c.clear();
});

const WORDS = { words: ['idiot'], allowed: [], check_names: false };
const SPAM = { flood: null, repeats: null, mentions: null, emoji: null, lines: null, capitals: null };
const save = async (rule: object, by = admin) => {
  by.clear();
  await by.send('save_automod_rule', { rule: { name: 'Rule', enabled: true, kind: 'words', config: WORDS, block: true, ...rule } });
  const { rules, saved_id } = by.last('automod_settings') ?? { rules: [], saved_id: '' };
  return { id: saved_id as string, rule: rules.find(({ id }: { id: string }) => id === saved_id), error: by.last('error')?.message as string | undefined };
};
const messagesIn = (c: Member, channelId: string) => c.messages
  .filter(({ type, payload }) => type === 'new_message' && payload.message.channel_id === channelId).map(({ payload }) => payload.message);
const say = async (c: Member, channel_id: string, content: string) => {
  c.clear();
  await c.send('send_message', { channel_id, content });
  return c.last('error');
};

test('a rule stops messages, edits and files, and gives the text back', async () => {
  const { id } = await app.channel();
  assert.equal(await say(member, id, 'you idiot'), undefined);
  await save({});
  assert.deepEqual(await say(member, id, 'you 1d1ot'), {
    message: 'Your message contains a word that is not allowed here', refused: { channel_id: id, content: 'you 1d1ot', reply_to_message_id: null }
  });
  assert.equal(messagesIn(member, id).length, 0);
  assert.equal(await say(member, id, 'you genius'), undefined);
  const [{ id: message_id }] = messagesIn(member, id);
  await member.send('edit_message', { channel_id: id, message_id, content: 'you idiot' });
  assert.match(member.last('error').message, /not allowed/);
  const upload = await app.upload(member, id, 'idiot.txt', 'hello');
  member.clear();
  await member.send('complete_file_upload', { upload_id: upload, content: '' });
  assert.equal(messagesIn(member, id).length, 0);
  assert.match(JSON.stringify(member.messages), /not allowed/);

  await save({ message: 'Be nice' });
  await admin.send('delete_automod_rule', { id: (await app.models.getAutomodRules())[0]!.id });
  assert.equal((await say(member, id, 'idiot')).message, 'Be nice');
});

test('who is exempt', async () => {
  const [a, b] = [await app.channel(), await app.channel()];
  const friends = await app.grant(member.id, []);
  await save({ exempt_channel_ids: [a.id] });
  assert.equal(await say(member, a.id, 'idiot'), undefined);
  assert.ok(await say(member, b.id, 'idiot'));
  assert.equal(await say(admin, b.id, 'idiot'), undefined);
  assert.ok(await say(editor, b.id, 'idiot'));
  await save({ exempt_role_ids: [friends.id], message: 'second' });
  assert.notEqual((await say(member, b.id, 'idiot')).message, 'second');
  await app.grant(member.id, ['manage_messages']);
  assert.equal(await say(member, b.id, 'idiot'), undefined);
});

test('floods, repeats and too much of something', async () => {
  const [a, b] = [await app.channel(), await app.channel()];
  await save({ kind: 'spam', config: { ...SPAM, repeats: { count: 2, seconds: 60 }, mentions: 2 } });
  assert.equal(await say(member, a.id, 'Buy now'), undefined);
  assert.equal(await say(member, b.id, 'buy NOW!'), undefined);
  assert.match((await say(member, a.id, 'buy now')).message, /several times/);
  assert.match((await say(member, a.id, '@here @here @here')).message, /mentions too many/);
  await save({ kind: 'spam', config: { ...SPAM, flood: { count: 5, seconds: 3600 } } });
  assert.equal(await say(member, a.id, 'five'), undefined);
  assert.match((await say(member, a.id, 'six')).message, /too quickly/);
  assert.equal(await say(editor, a.id, 'somebody else'), undefined);
});

test('links', async () => {
  const { id } = await app.channel();
  await save({ kind: 'links', config: { only: 'all', allowed_hosts: ['example.com'] } });
  assert.equal(await say(member, id, 'https://www.example.com/x'), undefined);
  assert.match((await say(member, id, 'https://other.test')).message, /other\.test/);
});

test('alerts say who, where and what, but not to people who may not know the channel', async () => {
  const [open, alerts, secret] = [await app.channel(), await app.channel(), await app.channel()];
  await app.models.setPermissionOverride({
    target_type: 'channel', target_id: secret.id, subject_type: 'role', subject_id: (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!.id,
    allow: [], deny: ['view_channel']
  });
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: secret.id, subject_type: 'member', subject_id: member.id, allow: ['view_channel'], deny: [] });
  const saved = await save({ block: false, alert_channel_id: alerts.id, name: 'Rude *words*' }, editor);
  assert.equal(saved.rule.alert_channel_id, alerts.id);
  assert.ok(editor.last('automod_settings').public_channel_ids.includes(alerts.id));
  assert.ok(!editor.last('automod_settings').public_channel_ids.includes(secret.id));

  editor.clear();
  assert.equal(await say(member, open.id, 'idiot ```@everyone'), undefined);
  const [alert] = messagesIn(editor, alerts.id);
  assert.equal(alert.user.username, 'AutoMod');
  assert.match(alert.content, new RegExp(`<@${member.id}>.*Rude \\\\\\*words.*<#${open.id}>.*not blocked`));
  assert.ok(alert.content.includes('idiot `\u200b`\u200b`@everyone'));

  // One alert for the same member and rule in a while.
  await say(member, open.id, 'idiot again');
  assert.equal(messagesIn(editor, alerts.id).length, 1);

  await admin.send('delete_automod_rule', { id: saved.id });
  await save({ name: 'Other', block: false, alert_channel_id: alerts.id });
  editor.clear();
  await say(member, secret.id, 'idiot and a secret');
  const [hidden] = messagesIn(editor, alerts.id);
  assert.ok(!hidden.content.includes('secret') && !hidden.content.includes(secret.id));
});

test('timeouts by AutoMod are real, in the log, and never make another one shorter', async () => {
  const { id } = await app.channel();
  await save({ timeout_seconds: 60, name: 'Harsh' });
  await save({ timeout_seconds: 3600, block: false, name: 'Harsher' });
  audit.length = 0;
  assert.ok(await say(member, id, 'idiot'));
  const { until, reason } = member.last('moderation_state')?.own_timeout ?? (await app.models.getAutomodRules(), (await (require('../src/access') as typeof import('../src/access')).getAccess()).timeoutOf(member.id))!;
  assert.ok(until > Date.now() + 3_500_000);
  assert.equal(reason, 'AutoMod: Harsher');
  const [entry] = audit;
  assert.deepEqual([entry!.action, entry!.targetId, (await app.models.getUserById(entry!.actorId))!.username], ['member.timeout', member.id, 'AutoMod']);
  assert.equal(audit.length, 1);
  assert.match((await say(member, id, 'hello')).message, /cannot write/);
});

test('names of new members and own nicknames follow the word rules, if a rule says so', async () => {
  await member.send('set_nickname', { nickname: 'Idiot' });
  assert.equal(member.last('nickname_updated').nickname, 'Idiot');
  await member.send('set_nickname', { nickname: null });
  await save({ config: { ...WORDS, check_names: true } });
  await member.send('set_nickname', { nickname: 'BigIdiot' });
  assert.match(member.last('error').message, /name is not allowed/);

  const c = app.connect();
  await c.send('auth:request', { username: 'Idiot', publicKey: 'ml-dsa-87:' + Buffer.alloc(2592, 7).toString('base64') });
  assert.match(c.last('error').message, /name is not allowed/);

  // Members from before stay, and a new name that is not allowed is ignored.
  const back = await app.member('idiot', undefined, member.pair);
  assert.equal(back.id, member.id);
  assert.notEqual(back.last('authenticated').user.username, 'idiot');
});

test('only those with the right edit rules, and only with valid values', async () => {
  for (const [type, payload] of [['get_automod', {}], ['save_automod_rule', { rule: {} }], ['delete_automod_rule', { id: 'x' }], ['test_automod', { content: 'x' }],
    ['save_raid_settings', { raid: {} }], ['pause_joining', { minutes: 5 }]] as const) {
    member.clear();
    await member.send(type, payload);
    assert.match(member.last('error').message, /cannot manage AutoMod/);
    assert.equal(member.messages.length, 1);
  }
  for (const rule of [null, 1, { name: '' }, { name: 'x'.repeat(61) }, { kind: 'other' }, { config: null }, { id: 'missing' }, { block: false }, { timeout_seconds: 1 },
    { timeout_seconds: '60' }, { alert_channel_id: 'missing' }, { alert_channel_id: {} }, { exempt_role_ids: 'x' }, { exempt_channel_ids: [{}] }, { message: 5 }]) {
    admin.clear();
    await admin.send('save_automod_rule', { rule: rule && typeof rule === 'object' ? { name: 'Rule', enabled: true, kind: 'words', config: WORDS, block: true, ...rule } : rule });
    assert.ok(admin.last('error'), JSON.stringify(rule));
    assert.equal(admin.last('error').message === 'Internal server error', false, JSON.stringify(rule));
  }
  assert.match((await save({ timeout_seconds: 60 }, editor)).error!, /may not time out members yourself/);
  assert.equal((await app.models.getAutomodRules()).length, 0);

  const { id } = await save({});
  audit.length = 0;
  await save({ id, enabled: false });
  assert.deepEqual(audit.map(({ action, details }) => [action, details]), [['automod.update', { enabled: { from: true, to: false } }]]);
  assert.match((await save({ id, kind: 'links', config: { only: 'all' } })).error!, /Invalid/);
});

test('hidden channels in a rule stay hidden and stay in the rule', async () => {
  const [secret, open] = [await app.channel(), await app.channel()];
  const everyone = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!;
  await app.models.setPermissionOverride({ target_type: 'channel', target_id: secret.id, subject_type: 'role', subject_id: everyone.id, allow: [], deny: ['view_channel'] });
  const { id } = await save({ alert_channel_id: secret.id, exempt_channel_ids: [secret.id] });
  await editor.send('get_automod', {});
  assert.ok(!JSON.stringify(editor.messages).includes(secret.id));
  const { rule } = await save({ id, alert_channel_id: 'hidden', exempt_channel_ids: [open.id] }, editor);
  assert.deepEqual([rule.alert_channel_id, rule.exempt_channel_ids], ['hidden', [open.id]]);
  const [stored] = await app.models.getAutomodRules();
  assert.deepEqual([stored!.alert_channel_id, stored!.exempt_channel_ids], [secret.id, [open.id, secret.id]]);
  assert.match((await save({ alert_channel_id: secret.id }, editor)).error!, /Choose a text channel/);
});

test('a text can be tested against all rules or one that is not saved yet', async () => {
  const { id } = await save({ name: 'Saved' });
  await admin.send('test_automod', { content: 'IDIOT', request_id: 'a' });
  const { hits, request_id } = admin.last('automod_test');
  assert.equal(request_id, 'a');
  assert.deepEqual([hits.length, hits[0].rule_id, hits[0].found], [1, id, 'idiot']);
  await admin.send('test_automod', { content: 'HELLO THERE FRIENDS', rule: { kind: 'spam', config: { ...SPAM, capitals: 70 } } });
  assert.equal(admin.last('automod_test').hits.length, 1);
  await admin.send('test_automod', { content: 'x'.repeat(4001) });
  assert.match(admin.last('error').message, /4000/);
});
