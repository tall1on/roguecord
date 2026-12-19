import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import type { ClientConnection } from '../src/ws/connectionManager';

const hash = (key: string) => crypto.createHash('sha256').update(key).digest('hex');
function legacy() {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
  return { key, sign: (text: string) => crypto.sign('sha256', Buffer.from(text), {
    key: pair.privateKey, dsaEncoding: 'ieee-p1363'
  }).toString('hex') };
}
function pq() {
  const pair = ml_dsa87.keygen();
  const key = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
  return { key, sign: (text: string) => Buffer.from(ml_dsa87.sign(Buffer.from(text), pair.secretKey)).toString('hex') };
}

const original = legacy();
let models: typeof import('../src/models');
let handleMessage: typeof import('../src/ws/handlers').handleMessage;
const directory = mkdtempSync(join(tmpdir(), 'roguecord-auth-'));
const file = join(directory, 'roguecord.db');
let database: typeof import('../src/db');
before(async () => {
  const seed = new DatabaseSync(file);
  seed.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, public_key TEXT UNIQUE, role TEXT DEFAULT 'user', created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users (id, username, public_key) VALUES ('legacy', 'Alice', '${original.key}');
  `);
  seed.close();
  process.env.ROGUECORD_DATA_DIR = directory;
  database = require('../src/db');
  await database.databaseReady();
  models = require('../src/models');
  ({ handleMessage } = require('../src/ws/handlers'));
});
after(async () => {
  await database.prisma.$disconnect();
  rmSync(directory, { recursive: true, force: true });
});

function connection() {
  const messages: any[] = [];
  const client = { isAlive: true, ipAddress: '127.0.0.1', ws: {
    readyState: 1, send: (text: string) => messages.push(JSON.parse(text)), close() { this.readyState = 3; }
  } } as unknown as ClientConnection;
  async function send(type: string, payload: unknown) {
    messages.length = 0;
    await handleMessage(client, JSON.stringify({ type, payload }));
    return messages[0];
  }
  return {
    client, send, messages,
    request: (publicKey: string, previousKeyIds?: string[]) => send('auth:request', { username: 'Bob', publicKey, previousKeyIds }),
    respond: (signature: string, previousSignature?: string) => send('auth:response', { signature, previousSignature })
  };
}

test('backfills the exact PEM including trailing newline; legacy login defers profile writes', async () => {
  const row = await models.findPreviousIdentity([hash(original.key)]);
  assert.equal(row?.id, 'legacy');
  assert.equal(await models.findPreviousIdentity([hash(original.key.trim())]), undefined);
  const c = connection();
  const { payload } = await c.request(original.key);
  assert.match(payload.challenge, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(payload), ['challenge']);
  const sig = original.sign(payload.challenge);
  assert.equal((await c.respond(sig + 'zz')).type, 'error');
  assert.equal((await c.respond(sig)).type, 'error');
  assert.equal((await models.getUserById('legacy'))?.username, 'Alice');
  const next = await c.request(original.key);
  assert.equal((await c.respond(original.sign(next.payload.challenge))).type, 'authenticated');
  assert.equal(c.client.userId, 'legacy');
});

test('private inbox: signed keys, offline ciphertext, recipient ACK, receipts and leave', async () => {
  const { createMailbox, checkBundle, randomId } = await import('../../client/src/utils/inboxCrypto');
  async function enroll() {
    const seed = crypto.randomBytes(32);
    const pair = ml_dsa87.keygen(seed);
    const publicKey = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
    const box = await createMailbox({ algorithm: 'ML-DSA-87', publicKey, seed: seed.toString('base64') });
    const guild = connection();
    const { payload } = await guild.request(publicKey);
    const signature = ml_dsa87.sign(Buffer.from(payload.challenge), pair.secretKey);
    assert.equal((await guild.respond(Buffer.from(signature).toString('hex'))).type, 'authenticated');
    assert.equal((await guild.send('dm:register', box.registration)).payload.id, box.id);
    return box;
  }
  async function login(box: Awaited<ReturnType<typeof enroll>>) {
    const socket = connection();
    const { payload } = await socket.send('dm:hello', {});
    const signature = await box.login(payload.nonce);
    assert.equal((await socket.send('dm:login', { id: box.id, signature })).type, 'dm:directory');
    return socket;
  }
  const alice = await enroll();
  const bob = await enroll();
  const a = await login(alice);
  const peer = bob.id;
  const bobKey = await checkBundle(peer, (await a.send('dm:key', { peer })).payload.bundle);
  await assert.rejects(checkBundle(alice.id, bobKey));
  const id = randomId();
  const message = { kind: 'text', members: [alice.id, peer], text: 'private text' };
  const body = await alice.seal(bobKey, id, message);
  assert.ok(!body.includes(message.text));
  assert.equal((await a.send('dm:send', { peer, id, body })).payload.accepted, true);
  const b = await login(bob);
  assert.equal(b.messages[1].payload.body, body);
  const aliceKey = await checkBundle(alice.id, (await b.send('dm:key', { peer: alice.id })).payload.bundle);
  assert.deepEqual(await bob.open(aliceKey, id, body), message);
  await assert.rejects(bob.open(aliceKey, randomId(), body));
  const queued = () => database.prisma.dm_queue.count({ where: { id } });
  await a.send('dm:ack', { peer, id });
  assert.equal(await queued(), 1);
  await b.send('dm:ack', { peer: alice.id, id });
  assert.equal(await queued(), 0);
  const ref = randomId();
  const receipt = { kind: 'Read', ref: id };
  await b.send('dm:send', { peer: alice.id, id: ref, body: await bob.seal(aliceKey, ref, receipt) });
  assert.deepEqual(await alice.open(bobKey, ref, a.messages.at(-1).payload.body), receipt);
  await a.send('dm:send', { peer, id, body });
  await b.send('dm:leave', {});
  assert.equal(await queued(), 0);
  assert.equal((await a.send('dm:send', { peer, id, body })).payload.error, 'No route to user');
});

test('v2 inbox: relay claims distinct signed prekeys, retries survive restart and delayed packets decrypt once', async () => {
  await import('fake-indexeddb/auto');
  const { openRatchet } = await import('../../client/src/utils/inboxRatchet');
  const { createMailbox, checkBundle, verifyPrekey, randomId } = await import('../../client/src/utils/inboxCrypto');
  async function enroll() {
    const seed = crypto.randomBytes(32);
    const pair = ml_dsa87.keygen(seed);
    const publicKey = 'ml-dsa-87:' + Buffer.from(pair.publicKey).toString('base64');
    const box = await createMailbox({ algorithm: 'ML-DSA-87', publicKey, seed: seed.toString('base64') });
    const state = await openRatchet(box.id);
    const guild = connection();
    const { payload } = await guild.request(publicKey);
    await guild.respond(Buffer.from(ml_dsa87.sign(Buffer.from(payload.challenge), pair.secretKey)).toString('hex'));
    await guild.send('dm:register', box.registration);
    const socket = connection();
    const hello = await socket.send('dm:hello', {});
    const { device } = state;
    const signature = await box.login(hello.payload.nonce, device);
    await socket.send('dm:login', { id: box.id, device, signature });
    assert.ok(socket.messages.some(m => m.type === 'dm:refill'));
    const publication = await box.publish(device, await state.prekeys());
    assert.equal((await socket.send('dm:publish', publication)).payload.device, device);
    return { box, socket, state, id: box.id, device };
  }
  const a = await enroll();
  const b = await enroll();
  const target = { peer: b.id, device: b.device };
  const key = await checkBundle(b.id, (await a.socket.send('dm:key', target)).payload.bundle);
  const source = await checkBundle(a.id, (await b.socket.send('dm:key', { peer: a.id })).payload.bundle);
  const first = (await a.socket.send('dm:claim', target)).payload.stock;
  const second = (await a.socket.send('dm:claim', target)).payload.stock;
  const otk = await verifyPrekey(key, b.device, first);
  assert.notEqual(otk, await verifyPrekey(key, b.device, second));
  await assert.rejects(verifyPrekey(key, b.device, { ...first, batch: second.batch.replace(otk, a.device) }));
  const noClaim = async (): Promise<string> => assert.fail('Unexpected prekey request');
  const packet = randomId();
  const one = await a.state.outgoing(b.id, b.device, packet, 'first', async () => otk);
  const body = await a.box.seal(key, packet, one.frame);
  await a.state.commit(one.changes.set('out', body), { name: packet, value: 'first' });
  a.state.close();
  a.state = await openRatchet(a.id);
  assert.equal(await a.state.load('out'), body);
  assert.deepEqual(await a.state.history(a.box.load), ['first']);
  const later = randomId();
  const two = await a.state.outgoing(b.id, b.device, later, 'second', noClaim);
  await a.state.commit(two.changes);
  const received = await b.state.incoming(a.id, later, two.frame);
  assert.equal(received.content, 'second');
  await b.state.commit(received.changes);
  b.state.close();
  b.state = await openRatchet(b.id);
  const accepted = await a.socket.send('dm:send', { ...target, id: packet, body });
  assert.equal(accepted.payload.accepted, true);
  const frame = await b.box.open(source, packet, b.socket.messages.at(-1).payload.body);
  const delayed = await b.state.incoming(a.id, packet, frame);
  assert.equal(delayed.content, 'first');
  await b.state.commit(delayed.changes);
  await assert.rejects(b.state.incoming(a.id, packet, frame));
  const reply = await b.state.outgoing(a.id, a.device, later, 'read', noClaim);
  await b.state.commit(reply.changes);
  const receipt = await a.state.incoming(b.id, later, reply.frame);
  assert.equal(receipt.content, 'read');
  await a.state.commit(receipt.changes);
  const next = await a.state.outgoing(b.id, b.device, packet, 'third', noClaim);
  assert.equal(next.frame.type, 1);
  assert.equal((await b.state.incoming(a.id, packet, next.frame)).content, 'third');
  const secondDevice = crypto.randomBytes(32).toString('base64url').replace(/-/g, '+').replace(/_/g, '/');
  async function loginSecond() {
    const socket = connection();
    const hello = await socket.send('dm:hello', {});
    const signature = await b.box.login(hello.payload.nonce, secondDevice);
    await socket.send('dm:login', { id: b.id, device: secondDevice, signature });
    return socket;
  }
  const other = await loginSecond();
  assert.ok(other.messages.some(m => m.type === 'dm:refill'));
  assert.ok(!other.messages.some(m => m.type === 'dm:packet'));
  const keys = Array.from({ length: 16 }, () => crypto.randomBytes(32).toString('base64').slice(0, 43));
  await other.send('dm:publish', await b.box.publish(secondDevice, keys));
  assert.equal(b.socket.client.ws.readyState, 1);
  const sibling = { peer: b.id, device: secondDevice };
  assert.equal((await b.socket.send('dm:claim', sibling)).payload.stock.used, 1);
  const { disconnectInbox } = await import('../src/ws/inbox');
  disconnectInbox(other.client);
  const shared = randomId();
  const sentCopy = randomId();
  assert.equal((await a.socket.send('dm:send', { ...target, id: shared, body: 'AAAA' })).payload.accepted, true);
  assert.equal((await a.socket.send('dm:send', { ...sibling, id: shared, body: 'BBBB' })).payload.accepted, true);
  assert.equal((await b.socket.send('dm:send', { ...sibling, id: sentCopy, body: 'CCCC' })).payload.accepted, true);
  assert.equal(await database.prisma.dm_queue.count({ where: { id: shared } }), 2);
  await b.socket.send('dm:ack', { peer: a.id, id: shared });
  assert.equal(await database.prisma.dm_queue.count({ where: { id: shared } }), 1);
  const resumed = await loginSecond();
  assert.deepEqual(resumed.messages.filter(m => m.type === 'dm:packet').map(m => m.payload.body), ['BBBB', 'CCCC']);
  await resumed.send('dm:ack', { peer: a.id, id: shared });
  await resumed.send('dm:ack', { peer: b.id, id: sentCopy });
  assert.equal(await database.prisma.dm_queue.count({ where: { id: { in: [shared, sentCopy] } } }), 0);
  await b.socket.send('dm:leave', {});
  assert.equal((await a.socket.send('dm:claim', target)).payload.stock, undefined);
  a.state.close();
  b.state.close();
});

test('validates history and key encoding; no creation until ML-DSA proof', async () => {
  const target = pq();
  const c = connection();
  assert.equal((await c.request(target.key + '=')).type, 'error');
  assert.equal((await c.request(target.key, ['bad'])).type, 'error');
  assert.equal((await c.request(target.key, Array(129).fill(hash(original.key)))).type, 'error');
  assert.equal((await c.request(legacy().key, [hash(original.key)])).type, 'error');
  const { payload } = await c.request(target.key, Array(128).fill(hash('unknown')));
  assert.equal(await models.getUserByPublicKey(target.key), undefined);
  assert.equal((await c.respond(target.sign(payload.challenge))).type, 'authenticated');
  const login = connection();
  const result = await login.request(target.key, [hash(original.key)]);
  assert.equal(result.payload.previousKeyId, undefined);
  assert.equal((await login.respond(target.sign(result.payload.challenge))).type, 'authenticated');
  assert.equal(login.client.userId, c.client.userId);
});

async function rotation(old: ReturnType<typeof legacy>, target = pq(), ids = [hash(old.key)]) {
  const c = connection();
  const { payload } = await c.request(target.key, ids);
  assert.equal(payload.previousKeyId, hash(old.key));
  const text = JSON.stringify(['roguecord:rotate:v1', payload.challenge, payload.previousKeyId, target.key]);
  const sign = () => c.respond(target.sign(text), old.sign(text));
  return { c, target, text, sign, challenge: payload.challenge };
}

test('newest known key wins; both proofs bind the rotation; stale and replayed proofs fail', async () => {
  const old = legacy();
  const user = await models.createUser('Before', old.key);
  const first = await rotation(old, pq(), [hash('missing'), hash(old.key), hash(original.key)]);
  assert.equal((await first.c.respond(first.target.sign(first.text))).type, 'error');
  assert.equal((await first.sign()).type, 'error');
  const raw = await rotation(old);
  assert.equal((await raw.c.respond(raw.target.sign(raw.text), old.sign(raw.challenge))).type, 'error');
  const wrong = await rotation(old);
  assert.equal((await wrong.c.respond(wrong.target.sign(wrong.challenge), old.sign(wrong.text))).type, 'error');
  assert.equal((await models.getUserById(user.id))?.username, 'Before');
  const winner = await rotation(old);
  const stale = await rotation(old);
  assert.equal((await winner.sign()).type, 'authenticated');
  assert.equal(winner.c.client.userId, user.id);
  assert.equal((await winner.sign()).type, 'error');
  assert.equal((await stale.sign()).type, 'error');
  assert.equal(await models.getUserByPublicKey(stale.target.key), undefined);
  assert.equal(await models.findPreviousIdentity([hash(old.key)]), undefined);
  const again = await rotation(winner.target);
  assert.equal((await again.sign()).type, 'authenticated');
  assert.equal(again.c.client.userId, user.id);
});

test('target claimed during challenge cannot merge accounts', async () => {
  const attempt = await rotation(original);
  const other = await models.createUser('Other', attempt.target.key);
  assert.equal((await attempt.sign()).type, 'error');
  assert.equal((await models.getUserByPublicKey(original.key))?.id, 'legacy');
  assert.equal((await models.getUserById(other.id))?.username, 'Other');
});

test('rechecks bans on both keys, identity and IP before rotation', async () => {
  for (const field of ['source', 'target', 'user', 'ip']) {
    const attempt = await rotation(original);
    await models.dbRun(`INSERT INTO ban_rules (id, moderator_user_id, target_public_key, target_user_id, target_ip, blacklist_ip)
      VALUES ('ban', 'legacy', ?, ?, ?, 1)`, [field === 'source' ? original.key : field === 'target' ? attempt.target.key : null,
      field === 'user' ? 'legacy' : null, field === 'ip' ? '127.0.0.1' : null]);
    assert.equal((await attempt.sign()).type, 'auth:banned');
    assert.equal((await models.getUserById('legacy'))?.public_key, original.key);
    await models.dbRun('DELETE FROM ban_rules');
  }
});
