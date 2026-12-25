import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { AuditEntry } from '../src/audit';
import { startServer, type TestServer } from './harness';

let app: TestServer;
let admin: Awaited<ReturnType<TestServer['member']>>;
const audit: AuditEntry[] = [];
let addresses = 0;
/** Wrong attempts are counted per address, so every test gets its own. */
let ip = '';

before(async () => {
  app = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  admin = await app.member('admin');
  await app.makeAdmin(admin.id);
});
beforeEach(async () => {
  ip = `198.51.100.${++addresses}`;
  audit.length = 0;
  await setMode('open');
});

const setMode = async (mode: string, password?: string) => {
  await admin.send('update_join_settings', { mode, password });
  assert.equal(admin.last('join_settings').mode, mode);
};
const invite = async (by: { send: typeof admin.send; last: typeof admin.last }, options: object = {}) => {
  await by.send('create_invite', { expires_in: null, max_uses: null, ...options });
  return by.last('invite_created').invite as { id: string; code: string };
};

/** Somebody without an account. `join` undefined is an app that does not know of invites. */
function newcomer(join?: object, address = ip, pair = ml_dsa87.keygen()) {
  const publicKey = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
  const c = app.connect(address);
  const request = async (credentials = join) => {
    await c.send('auth:request', { username: 'new', publicKey, join: credentials });
    return c.messages.at(-1);
  };
  const respond = async () => {
    const { challenge, serverId } = c.last('auth:challenge');
    const text = JSON.stringify(['roguecord:auth:v2', 'chat.example', serverId, challenge, publicKey]);
    await c.send('auth:response', { host: 'chat.example', signature: Buffer.from(ml_dsa87.sign(Buffer.from(text), pair.secretKey)).toString('hex') });
    return !!c.last('authenticated');
  };
  return { ...c, request, respond, enter: async () => (await request()).type === 'auth:challenge' && respond(), pair, publicKey };
}

test('an open server lets everybody in, with or without an invite', async () => {
  assert.equal(await newcomer().enter(), true);
  assert.equal(await newcomer({ code: 'NOSUCHCODE22' }).enter(), true);
});

test('with invites only, newcomers need one and members do not', async () => {
  const member = await app.member('old', ip);
  await setMode('invite');
  assert.equal((await newcomer({}).request()).type, 'auth:join_required');
  const wrong = await newcomer({ code: 'NOSUCHCODE22' }).request();
  assert.deepEqual([wrong.payload.mode, wrong.payload.reason], ['invite', 'invalid']);

  // An app from before only shows text.
  const old = await newcomer().request();
  assert.equal(old.type, 'error');
  assert.match(old.payload.message, /only accepts new members with an invite.*Update/);

  assert.ok(await app.member('old', ip, member.pair));
  const { code } = await invite(admin);
  assert.equal(await newcomer({ code: ` ${code.toLowerCase()} ` }).enter(), true);
  assert.equal(audit.filter(({ action }) => action === 'invite.use').length, 1);
  assert.ok(!JSON.stringify(audit).includes(code));
});

test('removed members have to join again like somebody new', async () => {
  const kicked = await app.member('kicked', ip);
  const banned = await app.member('banned', ip);
  await app.grant(kicked.id, ['pin_messages']);
  const roles = (await app.models.getUserServerRoles((await app.models.getServer())!.id, kicked.id)).length;
  await setMode('invite');
  await admin.send('kick_member', { targetUserId: kicked.id });
  await admin.send('ban_member', { targetUserId: banned.id });
  await admin.send('unban_member', { targetUserId: banned.id });

  const back = async (pair: typeof kicked.pair, join: object) => {
    const c = newcomer(join, ip, pair);
    return { c, entered: await c.enter() };
  };
  const refused = await back(kicked.pair, {});
  assert.deepEqual([refused.entered, refused.c.last('auth:join_required').mode], [false, 'invite']);
  const { code } = await invite(admin, { max_uses: 1 });
  const returned = await back(kicked.pair, { code });
  assert.equal(returned.entered, true);
  assert.equal(returned.c.last('authenticated').user.id, kicked.id);
  assert.equal((await app.models.getUserServerRoles((await app.models.getServer())!.id, kicked.id)).length, roles);
  assert.equal((await back(kicked.pair, {})).entered, true, 'only once');

  await setMode('open');
  await admin.send('kick_member', { targetUserId: returned.c.last('authenticated').user.id });
  assert.equal((await back(kicked.pair, {})).entered, true, 'an open server lets everybody back in');
});

test('uses are counted once each, also when many come at the same moment', async () => {
  await setMode('invite');
  const { code, id } = await invite(admin, { max_uses: 2 });
  const people = Array.from({ length: 5 }, () => newcomer({ code }));
  for (const person of people) assert.equal((await person.request()).type, 'auth:challenge');
  const entered = await Promise.all(people.map((person) => person.respond()));
  assert.equal(entered.filter(Boolean).length, 2);
  assert.equal((await app.models.getInvite(id))!.uses, 2);
  assert.equal(people[entered.indexOf(false)]!.messages.at(-1).type, 'auth:join_required');
  assert.equal((await newcomer({ code }).request()).payload.reason, 'invalid');

  // Members who follow an invite use nothing up.
  const other = await invite(admin, { max_uses: 1 });
  const member = await app.member('again', ip, people[entered.indexOf(true)]!.pair);
  await member.send('auth:request', { username: 'again', publicKey: people[entered.indexOf(true)]!.publicKey, join: { code: other.code } });
  assert.equal((await app.models.getInvite(other.id))!.uses, 0);
});

test('expired and revoked invites and those of banned people do not work', async () => {
  const member = await app.member('host', ip);
  await setMode('invite');
  const expired = await invite(member, { expires_in: 1800 });
  await app.database.db.run('UPDATE invites SET expires_at = ? WHERE id = ?', [Date.now() - 1, expired.id]);
  assert.equal((await newcomer({ code: expired.code }).request()).payload.reason, 'invalid');

  const revoked = await invite(member);
  const waiting = newcomer({ code: revoked.code });
  await waiting.request();
  await member.send('revoke_invite', { id: revoked.id });
  assert.equal(await waiting.respond(), false, 'revoked between check and use');

  const banned = await invite(member);
  await app.models.createBanRule({ targetUserId: member.id, blacklistIdentity: true, blacklistIp: false, moderatorUserId: admin.id });
  assert.equal((await newcomer({ code: banned.code }).request()).payload.reason, 'invalid');
});

test('a ban wins over an invite and says so', async () => {
  const { code } = await invite(admin);
  const person = newcomer({ code });
  await app.models.createBanRule({ targetPublicKey: person.publicKey, blacklistIdentity: true, blacklistIp: false, moderatorUserId: admin.id });
  assert.equal((await person.request()).type, 'auth:banned');
});

test('invites hand out roles only as far as their creator may', async () => {
  const boss = await app.member('boss', ip);
  const low = await app.models.createServerRole({ serverId: app.serverId, name: 'Low', color: null, permissions: ['send_messages'] });
  const strong = await app.models.createServerRole({ serverId: app.serverId, name: 'Strong', color: null, permissions: ['ban_members'] });
  await app.grant(boss.id, ['manage_roles']);
  const high = await app.models.createServerRole({ serverId: app.serverId, name: 'High', color: null, permissions: [] });
  const refused = async (role_ids: unknown) => { boss.clear(); await boss.send('create_invite', { role_ids }); assert.ok(boss.last('error')); assert.ok(!boss.last('invite_created')); };
  await refused([strong.id]);
  await refused([high.id]);
  await refused(['nonsense']);
  await refused('nonsense');
  await refused([(await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'admin')!.id]);
  const member = await app.member('plain', ip);
  await member.send('create_invite', { role_ids: [low.id] });
  assert.ok(member.last('error'));

  const { code } = await invite(boss, { role_ids: [low.id] });
  const first = newcomer({ code });
  assert.equal(await first.enter(), true);
  assert.ok(first.last('authenticated').user.role_ids.includes(low.id), 'the roles are there from the start');
  // The role became stronger than its giver.
  await app.models.updateServerRole({ serverId: app.serverId, roleId: low.id, name: 'Low', color: null, permissions: ['ban_members'] });
  const second = newcomer({ code });
  assert.equal(await second.enter(), true);
  assert.ok(!second.last('authenticated').user.role_ids.includes(low.id));
});

test('members see and revoke their own invites, managers those of everybody without the code', async () => {
  const [ann, bob, manager] = [await app.member('ann', ip), await app.member('bob', ip), await app.member('manager', ip)];
  await app.grant(manager.id, ['manage_invites']);
  const { id, code } = await invite(ann);
  await bob.send('get_invites', {});
  assert.deepEqual(bob.last('invites_list'), { all: false, invites: [] });
  await bob.send('revoke_invite', { id });
  assert.equal(bob.last('error').message, 'Invite not found');
  await ann.send('get_invites', {});
  assert.equal(ann.last('invites_list').invites[0].code, code);
  await manager.send('get_invites', {});
  const seen = manager.last('invites_list').invites.find((entry: any) => entry.id === id);
  assert.deepEqual([seen.code, seen.code_start, seen.creator_name], [null, code.slice(0, 4), 'ann']);
  assert.ok(!JSON.stringify(manager.messages).includes(code));
  await manager.send('revoke_invite', { id });
  assert.equal(await app.models.getInvite(id), undefined);
  assert.equal(audit.at(-1)!.action, 'invite.revoke');
});

test('nonsense makes no invite, and the right to invite is needed', async () => {
  const member = await app.member('curious', ip);
  for (const payload of [null, undefined, 'x', { expires_in: 60 }, { expires_in: 'never' }, { max_uses: 0 }, { max_uses: 1.5 }, { max_uses: 1e9 }]) {
    member.clear();
    await member.send('create_invite', payload);
    if (payload && typeof payload === 'object') assert.ok(member.last('error'), JSON.stringify(payload));
  }
  await member.send('revoke_invite', null);
  await member.send('update_join_settings', { mode: 'open' });
  assert.match(member.last('error').message, /cannot change/);
  const everyone = (await app.models.getServerRoles(app.serverId)).find(({ key }) => key === 'all_users')!;
  const { code } = await invite(member);
  const set = (permissions: string[]) => app.models.updateServerRole({ serverId: app.serverId, roleId: everyone.id, name: everyone.name, color: null, permissions });
  await set(everyone.permissions.filter((key) => key !== 'create_invites'));
  member.clear();
  await member.send('create_invite', {});
  assert.ok(member.last('error'));
  await setMode('invite');
  assert.equal((await newcomer({ code }).request()).payload.reason, 'invalid', 'their older invites stop as well');
  await set(everyone.permissions);
  const stranger = app.connect(ip);
  for (const type of ['create_invite', 'get_invites', 'revoke_invite', 'get_join_settings', 'update_join_settings']) await stranger.send(type, {});
  assert.deepEqual(stranger.messages, []);
});

test('a server password lets newcomers in and is never sent or stored as text', async () => {
  const secret = 'correct horse';
  admin.clear();
  await admin.send('update_join_settings', { mode: 'password' });
  assert.ok(admin.last('error'), 'a password is needed');
  await admin.send('update_join_settings', { mode: 'password', password: 'abc' });
  assert.equal((await app.models.getJoinSettings()).mode, 'open');
  await setMode('password', secret);
  await setMode('password');
  assert.equal((await newcomer({}).request()).payload.mode, 'password');
  assert.equal((await newcomer({ password: 'wrong' }).request()).payload.reason, 'invalid');
  assert.equal(await newcomer({ password: secret }).enter(), true);
  assert.equal(await newcomer({ code: (await invite(admin)).code }).enter(), true, 'invites pass the password');
  assert.match((await app.models.getJoinSettings()).passwordHash!, /^scrypt\$/);
  assert.ok(!JSON.stringify([admin.messages, audit]).includes(secret));

  const waiting = newcomer({ password: secret });
  await waiting.request();
  await setMode('password', 'another one');
  assert.equal(await waiting.respond(), false, 'the password changed in between');
  await setMode('invite');
  assert.equal((await app.models.getJoinSettings()).passwordHash, null);
});

test('guessing stops working after some attempts, for this address only', async () => {
  await setMode('password', 'right one');
  const guesser = newcomer({});
  const answers = await Promise.all(Array.from({ length: 14 }, (_, i) => newcomer({ password: `guess ${i}` }).request()));
  assert.equal(answers.filter(({ payload }) => payload.reason === 'invalid').length, 10);
  assert.equal(answers.filter(({ payload }) => payload.reason === 'blocked').length, 4);
  assert.equal((await guesser.request({ password: 'right one' })).payload.reason, 'blocked');
  assert.equal((await newcomer({ password: 'right one' }, '203.0.113.9').request()).type, 'auth:challenge');
});

test('attempts are counted per network and forgotten after a while', () => {
  const { createAttemptLimit } = require('../src/attemptLimit') as typeof import('../src/attemptLimit');
  let now = 0;
  const limit = createAttemptLimit({ max: 2, windowMs: 1000, now: () => now });
  assert.ok(limit.start('2001:db8:1:2::1') && limit.start('2001:0db8:1:2:ffff::7'));
  assert.equal(limit.start('2001:db8:1:2:3:4:5:6'), false);
  assert.ok(limit.start('2001:db8:1:3::1'));
  assert.ok(limit.start('192.0.2.1') && limit.start('192.0.2.1'));
  limit.succeed('192.0.2.1');
  assert.ok(limit.start('192.0.2.1'));
  assert.equal(limit.start('192.0.2.1'), false);
  now = 1000;
  assert.ok(limit.start('192.0.2.1'));
});
