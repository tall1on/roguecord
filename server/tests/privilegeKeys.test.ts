import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { AuditEntry } from '../src/audit';
import { startServer, type TestServer } from './harness';

type Member = Awaited<ReturnType<TestServer['member']>>;
let app: TestServer;
let admin: Member;
let addresses = 0;
const audit: AuditEntry[] = [];
const join = (name: string) => app.member(name, `198.51.100.${++addresses}`);
const role = (name: string, permissions: string[] = []) => app.models.createServerRole({ serverId: app.serverId, name, color: null, permissions });
const createKey = async (by: Member, role_id: string, options: object = {}) => {
  by.clear();
  await by.send('create_privilege_key', { role_id, expires_in: null, max_uses: 1, ...options });
  return by.last('privilege_key_created') as { secret: string; key: { id: string } } | undefined;
};
const rolesOf = async (member: Member) => (await app.models.getUserServerRoles(app.serverId, member.id)).map(({ name }) => name);

before(async () => {
  app = await startServer();
  (require('../src/audit') as typeof import('../src/audit')).setAuditWriter(async (entry) => { audit.push(entry); });
  admin = await join('admin');
  await app.makeAdmin(admin.id);
});

test('a key adds its role once, next to the roles somebody has', async () => {
  const [first, second] = [await role('First'), await role('Second')];
  const member = await join('ann');
  await app.models.setUserServerRoles(app.serverId, member.id, [first.id]);
  const { secret, key } = (await createKey(admin, second.id, { note: ' for ann ' }))!;
  assert.match(secret, /^RK-[2-9A-Z]{8}(-[2-9A-Z]{6}){4}$/);

  await member.send('submit_admin_key', { key: ` ${secret.toLowerCase()} ` });
  assert.equal(member.last('role_updated').granted.name, 'Second');
  assert.deepEqual((await rolesOf(member)).sort(), ['First', 'Second', 'User']);
  assert.ok(admin.last('user_updated').user.role_ids.includes(second.id));

  const other = await join('bob');
  await other.send('submit_admin_key', { key: secret });
  assert.match(other.last('error').message, /used up/);
  assert.deepEqual(await rolesOf(other), ['User']);

  await admin.send('get_privilege_keys', {});
  const listed = admin.last('privilege_keys_list').keys.find((entry: any) => entry.id === key.id);
  assert.deepEqual([listed.note, listed.uses, listed.problem, listed.hash], ['for ann', 1, 'used_up', undefined]);
  const stored = JSON.stringify([await app.models.getPrivilegeKeys(), listed, audit]);
  for (const part of secret.split('-').slice(2)) assert.ok(!stored.includes(part));
  assert.deepEqual(audit.map(({ action }) => action), ['key.create', 'key.use']);
});

test('several people at once cannot use a key more often than allowed', async () => {
  const { secret, key } = (await createKey(admin, (await role('Two')).id, { max_uses: 2 }))!;
  const people = await Promise.all(Array.from({ length: 5 }, (_, i) => join(`p${i}`)));
  await Promise.all([...people, people[0]!].map((person) => person.send('submit_admin_key', { key: secret })));
  assert.equal(people.filter((person) => person.last('role_updated')).length, 2);
  assert.equal((await app.models.getPrivilegeKey(key.id))!.uses, 2);
});

test('having the role already uses nothing up', async () => {
  const { secret, key } = (await createKey(admin, (await role('Many')).id, { max_uses: null }))!;
  const member = await join('again');
  await member.send('submit_admin_key', { key: secret });
  await member.send('submit_admin_key', { key: secret });
  assert.match(member.last('error').message, /already have/);
  assert.equal((await app.models.getPrivilegeKey(key.id))!.uses, 1);
});

test('keys are only for roles their creator can give, now and when they are used', async () => {
  const low = await role('Low');
  const boss = await join('boss');
  const own = await app.grant(boss.id, ['manage_roles']);
  const high = await role('High');
  const builtIn = await app.models.getServerRoles(app.serverId);
  for (const id of [own.id, high.id, 'nonsense', ...builtIn.filter(({ isDefault }) => isDefault).map((entry) => entry.id)]) {
    assert.equal(await createKey(boss, id), undefined, id);
    assert.ok(boss.last('error'));
  }
  for (const options of [{ max_uses: 0 }, { expires_in: 5 }, { note: 'x'.repeat(101) }, { note: 5 }]) assert.equal(await createKey(boss, low.id, options), undefined);
  const plain = await join('plain');
  assert.equal(await createKey(plain, low.id), undefined);
  await plain.send('get_privilege_keys', {});
  assert.ok(!plain.last('privilege_keys_list'));

  const { secret } = (await createKey(boss, low.id))!;
  await app.models.updateServerRole({ serverId: app.serverId, roleId: low.id, name: 'Low', color: null, permissions: ['ban_members'] });
  await plain.send('submit_admin_key', { key: secret });
  assert.ok(!plain.last('role_updated'), 'the role can do more than its giver now');
  await app.models.updateServerRole({ serverId: app.serverId, roleId: low.id, name: 'Low', color: null, permissions: [] });
  await app.models.setUserServerRoles(app.serverId, boss.id, []);
  await plain.send('submit_admin_key', { key: secret });
  assert.ok(!plain.last('role_updated'), 'the giver lost the right');
});

test('keys can be deleted, and go with their role', async () => {
  const boss = await join('second boss');
  await app.grant(boss.id, ['manage_roles']);
  const high = await role('Above');
  const [a, b] = [(await createKey(admin, high.id))!, (await createKey(admin, high.id))!];
  await boss.send('delete_privilege_key', { id: a.key.id });
  assert.match(boss.last('error').message, /below/);
  await admin.send('delete_privilege_key', { id: a.key.id });
  assert.equal(await app.models.getPrivilegeKey(a.key.id), undefined);
  await app.models.deleteServerRole(app.serverId, high.id);
  assert.equal(await app.models.getPrivilegeKey(b.key.id), undefined);
});

test('guessing is limited, and the admin key still works', async () => {
  const guesser = await join('guesser');
  const { key } = (await createKey(admin, (await role('Prize')).id))!;
  for (let i = 0; i < 10; i++) await guesser.send('submit_admin_key', { key: `RK-${key.id}-${'A'.repeat(24)}` });
  assert.match(guesser.last('error').message, /does not exist/);
  await guesser.send('submit_admin_key', { key: `RK-${key.id}-${'A'.repeat(24)}` });
  assert.match(guesser.last('error').message, /Too many/);
  const typo = await join('typo');
  await typo.send('submit_admin_key', { key: 'rk-oops' });
  assert.match(typo.last('error').message, /does not exist/);
  for (const payload of [null, {}, { key: 5 }, { key: 'nonsense' }]) await guesser.send('submit_admin_key', payload);
  assert.deepEqual(await rolesOf(guesser), ['User']);

  await app.models.setUserServerRoles(app.serverId, admin.id, []);
  const { setAdminKeyEnabled } = require('../src/admin') as typeof import('../src/admin');
  await guesser.send('submit_admin_key', { key: setAdminKeyEnabled(true) });
  assert.deepEqual((await rolesOf(guesser)).sort(), ['Admin', 'User']);
});
