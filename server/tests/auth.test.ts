import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, after, test } from 'node:test';
import sqlite3 from 'sqlite3';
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
const file = join(directory, 'test.db');
let database: sqlite3.Database;
before(async () => {
  const seed = new sqlite3.Database(file);
  await new Promise<void>((resolve, reject) => seed.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, public_key TEXT UNIQUE, role TEXT DEFAULT 'user', created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users (id, username, public_key) VALUES ('legacy', 'Alice', '${original.key}');
  `, err => err ? reject(err) : resolve()));
  await new Promise<void>(resolve => seed.close(() => resolve()));
  const Database = sqlite3.Database;
  // Redirect startup to a pre-migration database without touching server data.
  sqlite3.Database = function (_path: string, ready: () => void) {
    return new Database(file, ready);
  } as unknown as typeof Database;
  try {
    const { db, channelsSchemaReady } = require('../src/db');
    database = db;
    await channelsSchemaReady;
  } finally {
    sqlite3.Database = Database;
  }
  models = require('../src/models');
  ({ handleMessage } = require('../src/ws/handlers'));
});
after(async () => {
  await new Promise<void>(resolve => database.close(() => resolve()));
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
  assert.ok((await a.send('dm:send', { peer, id, body })).payload.expires > Date.now());
  const b = await login(bob);
  assert.equal(b.messages[1].payload.body, body);
  const aliceKey = await checkBundle(alice.id, (await b.send('dm:key', { peer: alice.id })).payload.bundle);
  assert.deepEqual(await bob.open(aliceKey, id, body), message);
  await assert.rejects(bob.open(aliceKey, randomId(), body));
  const queued = () => new Promise<number>((resolve, reject) => database.get<{count: number}>('SELECT count(*) AS count FROM dm_queue WHERE id=?', id, (err, row) => err ? reject(err) : resolve(row.count)));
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
