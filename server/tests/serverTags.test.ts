import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import type { AuditEntry } from '../src/audit';
import { isTagEmoji, readTagAddress, readTagText } from '../src/tags';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let anna: Member;
let ben: Member;
let server: http.Server;
let base = '';
const audit: AuditEntry[] = [];

before(async () => {
  app = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
  const { handleTagRequest } = require('../src/http/tag') as typeof import('../src/http/tag');
  server = http.createServer(async (req, res) => {
    if (!await handleTagRequest(req, res, URL.parse(req.url!, 'http://localhost')!)) res.writeHead(418).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server?.closeAllConnections(); server?.close(); });

const SETTINGS = { text: 'RC', emoji: '🚗', description: 'We drive together', may_join: false, shows_foreign: true };
const set = async (values: object = {}, by = admin) => {
  by.clear();
  await by.send('update_tag_settings', { ...SETTINGS, ...values });
  return by.last('tag_settings') ?? by.last('error').message;
};
const other = { server_id: 'other-server', text: 'FUN', emoji: '🎉', address: 'wss://fun.example:1337' };
const wear = async (who: Member, tag: unknown) => {
  who.clear();
  await who.send('wear_server_tag', { tag });
  return who.last('server_tag_worn').problem;
};
const shown = async (viewer: Member, userId: string) => {
  await viewer.send('get_server_tags', {});
  const { user_id: _, ...tag } = viewer.last('server_tags').tags.find((entry: any) => entry.user_id === userId) ?? {};
  return tag.text ? tag : null;
};
const card = async () => {
  const response = await fetch(`${base}/api/tag`);
  return { status: response.status, origin: response.headers.get('access-control-allow-origin'), body: await response.json() as any };
};

beforeEach(async () => {
  await admin.send('update_join_settings', { mode: 'open' });
  // Changes are counted per member, so every test has its own.
  for (const c of [anna, ben]) c?.leave();
  [anna, ben] = [await app.member('anna'), await app.member('ben')];
  await set({ text: '', description: '' });
  audit.length = 0;
});

test('what can be a tag', () => {
  for (const text of ['RC', 'a', 'Дом', '東京', 'C++', ' ab ', 'ＲＣ']) assert.ok(readTagText(text), text);
  assert.equal(readTagText('ＲＣ'), 'RC');
  for (const text of ['', '  ', 'abcde', 'a b', '<b>', '\u202eab', '\u200b', '\ufdfa', 'a\u0301\u0302\u0303', 5, null]) assert.equal(readTagText(text), null, String(text));
  for (const emoji of ['🚗', '👨‍👩‍👧', '🇩🇪', '1️⃣']) assert.ok(isTagEmoji(emoji), emoji);
  for (const emoji of ['🚗🚗', 'a', '', '<:x:1>', null]) assert.ok(!isTagEmoji(emoji), String(emoji));
  for (const address of ['wss://a.example:1337', 'ws://localhost:1337', 'ws://[::1]:1337', 'wss://a.example:443/chat']) assert.equal(readTagAddress(address), address);
  for (const address of ['https://a.example', 'wss://a:b@c.example', 'wss://a.example/?x', 'wss://a.example/#x', 'wss://', 'wss://a b', 'javascript:alert(1)', `wss://${'a'.repeat(300)}`, null]) {
    assert.equal(readTagAddress(address), null, String(address));
  }
});

test('only those who manage the server give it a tag, and everybody hears of it', async () => {
  assert.equal(await set({}, anna), 'You cannot change the tag of this server');
  anna.clear();
  const settings = await set();
  assert.deepEqual(settings, { tag: { text: 'RC', emoji: '🚗' }, description: 'We drive together', may_join: false, shows_foreign: true, join_mode: 'open' });
  assert.deepEqual(anna.last('server_state').server.tag, { text: 'RC', emoji: '🚗' });
  assert.deepEqual(audit.map(({ action, details }) => [action, details]), [['server.tag', { tag: { from: null, to: '🚗 RC' }, description: { from: '', to: 'We drive together' } }]]);
  for (const [values, problem] of [[{ text: 'ABCDE' }, /1 to 4/], [{ emoji: 'x' }, /one emoji/], [{ description: 'x'.repeat(301) }, /300/], [{ may_join: 'yes' }, /Invalid/]] as const) {
    assert.match(await set(values), problem);
  }
  audit.length = 0;
  await set();
  assert.equal(audit.length, 0, 'nothing changed');
  const signedIn = await app.member('newer');
  assert.deepEqual(signedIn.last('authenticated').server.tag, { text: 'RC', emoji: '🚗' });
});

test('members see the tags of each other', async () => {
  assert.equal(await wear(anna, other), null);
  const seen = { ...other };
  assert.deepEqual(await shown(ben, anna.id), seen);
  ben.clear();
  assert.equal(await wear(anna, other), null);
  assert.equal(ben.last('server_tag_changed'), undefined, 'the same again is no news');
  await wear(anna, { ...other, text: 'FUNN' });
  assert.deepEqual(ben.last('server_tag_changed'), { user_id: anna.id, tag: { ...seen, text: 'FUNN' } });
  await wear(anna, null);
  assert.deepEqual(ben.last('server_tag_changed'), { user_id: anna.id, tag: null });
  assert.equal(await shown(ben, anna.id), null);
});

test('a tag that makes no sense is not shown', async () => {
  for (const wrong of [{ ...other, address: 'https://fun.example' }, { ...other, text: 'too long' }, { ...other, emoji: 'xx' }, { ...other, server_id: '<x>' }, { text: 'A' }, 'x', 5]) {
    assert.ok(await wear(anna, wrong), JSON.stringify(wrong));
    assert.equal(await shown(ben, anna.id), null);
  }
});

test('the own tag looks the way the admin chose, and never leads anywhere else', async () => {
  const fake = { server_id: app.serverId, text: 'RC', emoji: null, address: 'wss://evil.example:1337' };
  await wear(anna, fake);
  assert.equal(await shown(ben, anna.id), null, 'this server has no tag');
  await set();
  assert.deepEqual(await shown(ben, anna.id), { server_id: app.serverId, text: 'RC', emoji: '🚗', address: null });
  ben.clear();
  await set({ text: 'NEW', emoji: null });
  assert.deepEqual(ben.last('server_tags').tags.filter((tag: any) => tag.user_id === anna.id), [{ user_id: anna.id, server_id: app.serverId, text: 'NEW', emoji: null, address: null }]);
});

test('admins can hide the tags of other servers', async () => {
  await set();
  await wear(anna, other);
  await wear(ben, { server_id: app.serverId, text: 'RC', emoji: '🚗', address: 'wss://x.example:1' });
  anna.clear();
  await set({ shows_foreign: false });
  const { shows_foreign, tags } = anna.last('server_tags');
  assert.equal(shows_foreign, false);
  assert.deepEqual([anna, ben].map(({ id }) => tags.some((tag: any) => tag.user_id === id)), [false, true]);
  await wear(anna, { ...other, text: 'X' });
  assert.equal(ben.last('server_tag_changed').tag, null);
  await set();
  assert.equal((await shown(ben, anna.id))?.text, 'X');
});

test('AutoMod also checks tags', async () => {
  await wear(anna, other);
  await admin.send('save_automod_rule', { rule: { name: 'Rule', enabled: true, kind: 'words', config: { words: ['rude'], allowed: [], check_names: true }, block: true } });
  assert.match((await wear(anna, { ...other, text: 'RUDE' }))!, /not allowed/);
  assert.equal(await shown(ben, anna.id), null, 'the old one is not what they want any more');
  assert.equal(await wear(anna, other), null);
  // Admins chose this one.
  await set({ text: 'RUDE' });
  assert.equal(await wear(anna, { ...other, server_id: app.serverId }), null);
});

test('nobody changes their tag all the time', async () => {
  const problems: (string | null)[] = [];
  for (let i = 0; i < 12; i++) problems.push(await wear(anna, { ...other, text: `D${i}` }));
  assert.equal(problems.filter((problem) => problem === null).length, 10);
  assert.match(problems.at(-1)!, /too often/);
  assert.equal((await shown(ben, anna.id))?.text, 'D9');
});

test('strangers only learn something about a server with a tag', async () => {
  assert.deepEqual([(await card()).status, (await card()).body], [404, { message: 'This server has no tag' }]);
  await set();
  const before = (await card()).body.online;
  await app.models.updateUserPresenceStatus(ben.id, 'invisible');
  const { status, origin, body } = await card();
  assert.deepEqual([status, origin], [200, '*']);
  const { members, online, name, ...rest } = body;
  assert.deepEqual(rest, { id: app.serverId, description: 'We drive together', icon: null, tag: { text: 'RC', emoji: '🚗' }, join: 'open', invite: null });
  assert.equal(name, (await app.models.getServer())!.title);
  assert.equal(online, before - 1, 'ben does not want to be seen');
  assert.ok(members > online);
  await app.models.updateUserPresenceStatus(ben.id, 'online');
  assert.equal((await fetch(`${base}/api/tag`, { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await fetch(`${base}/api/tags`)).status, 418);
});

test('a tag can let people in where an invite is needed', async () => {
  await admin.send('update_join_settings', { mode: 'invite' });
  await set();
  assert.deepEqual([(await card()).body.join, (await card()).body.invite], ['invite', null]);
  assert.equal((await set({ may_join: true })).may_join, true);
  const { invite } = (await card()).body;
  assert.equal(typeof invite, 'string');
  assert.equal((await app.models.getInvites()).length, 1);
  await set({ may_join: true, description: 'Other' });
  assert.equal((await card()).body.invite, invite, 'the invite stays');
  assert.ok(!JSON.stringify(audit).includes(invite), 'the code is not in the audit log');

  // Revoked by hand, on the page with the invites.
  await admin.send('revoke_invite', { id: (await app.models.getInvites())[0]!.id });
  assert.equal((await card()).body.invite, null);
  await set({ may_join: true });
  const next = (await card()).body.invite;
  assert.ok(next && next !== invite);
  await set({ may_join: false });
  assert.deepEqual([(await card()).body.invite, (await app.models.getInvites()).length], [null, 0]);

  await set({ may_join: true });
  await set({ text: '', may_join: true });
  assert.equal((await app.models.getInvites()).length, 0, 'without a tag nobody needs the invite');
});

test('letting people in needs the right to create invites', async () => {
  const manager = await app.member('manager');
  await app.grant(manager.id, ['manage_server_settings']);
  // Everybody can have it from the role of all members.
  const everybody = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!;
  await admin.send('update_server_role', { serverId: app.serverId, roleId: everybody.id, name: everybody.name, permissions: everybody.permissions.filter((permission) => permission !== 'create_invites') });
  assert.match(await set({ may_join: true }, manager), /right to create invites/);
  assert.equal((await set({}, manager)).may_join, false);
});
