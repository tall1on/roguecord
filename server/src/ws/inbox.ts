import { randomBytes } from 'node:crypto';
import { db } from '../db';
import { keyId, verifyAuthSignature } from '../authKeys';
import type { ClientConnection } from './connectionManager';

const day = 86400000;
const guild = new Map<ClientConnection, { uid: string; key: string }>();
const sessions = new Map<ClientConnection, string>();
const devices = new WeakMap<ClientConnection, string>();
const curveKey = (key: unknown): key is string => typeof key === 'string' && /^[a-zA-Z0-9+/]{43}$/.test(key);
type Stock = { device: string; batch: string; signature: string; used: number };
const challenges = new WeakMap<ClientConnection, string>();
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const members = `dm_members m JOIN users u ON u.id=m.uid AND u.public_key_id=m.fingerprint`;
const directory = `SELECT fingerprint AS id, username AS name, device FROM ${members} LEFT JOIN dm_prekeys ON owner=fingerprint`;
const bundle = `SELECT fingerprint AS id, public_key AS publicKey, kem, proof FROM ${members} WHERE fingerprint=?`;

function rows<T>(sql: string, ...args: unknown[]) {
  return new Promise<T[]>((resolve, reject) => db.all<T>(sql, args, (err, result) => err ? reject(err) : resolve(result)));
}
function run(sql: string, ...args: unknown[]) {
  return new Promise<number>((resolve, reject) => db.run(sql, args, function(err) {
    if (err) reject(err); else resolve(this.changes);
  }));
}
function send(client: ClientConnection, type: string, payload: unknown) {
  if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: `dm:${type}`, payload }));
}
function broadcast(type: string, payload: unknown) {
  for (const client of sessions.keys()) send(client, type, payload);
}

export async function revokeInbox(uid: string) {
  for (const [client, auth] of guild) if (auth.uid === uid) guild.delete(client);
  const [old] = await rows<{fingerprint: string}>('DELETE FROM dm_members WHERE uid=? RETURNING fingerprint', uid);
  if (!old) return;
  const id = old.fingerprint;
  for (const [client, owner] of sessions) if (owner === id) {
    sessions.delete(client);
    client.ws.close(4003, 'Membership ended');
  }
  await run('DELETE FROM dm_queue WHERE sender=? OR recipient=?', id, id);
  broadcast('removed', { id });
}

export async function enableInbox(client: ClientConnection, uid: string, key: string) {
  if ((await rows('SELECT 1 FROM dm_members WHERE uid=? AND fingerprint<>?', uid, keyId(key))).length) await revokeInbox(uid);
  if (client.ws.readyState !== 1) return;
  guild.set(client, { uid, key });
}

export function disconnectInbox(client: ClientConnection) {
  guild.delete(client);
  sessions.delete(client);
  devices.delete(client);
  challenges.delete(client);
}

setInterval(() => {
  void run('DELETE FROM dm_queue WHERE expires<=?', Date.now()).catch(console.error);
}, 60000).unref();

// Dedicated inbox sockets never acquire a guild userId or change voice/presence.
export async function handleInbox(client: ClientConnection, type: string, p: any) {
  const auth = guild.get(client);
  if (type === 'dm:register' && auth && client.userId === auth.uid) {
    const id = keyId(auth.key);
    if (typeof p?.kem !== 'string' || !/^[A-Za-z0-9+/]{1579}=$/.test(p.kem)
      || !await verifyAuthSignature(auth.key, Buffer.from(`roguecord:kem:v1:${id}:${p.kem}`), p.proof)
      || guild.get(client) !== auth) return;
    const changed = await run(`INSERT INTO dm_members(uid,fingerprint,kem,proof)
      SELECT id,public_key_id,?,? FROM users WHERE id=? AND public_key_id=?
      ON CONFLICT(uid) DO UPDATE SET kem=excluded.kem, proof=excluded.proof`, p.kem, p.proof, auth.uid, id);
    if (changed) {
      broadcast('member', (await rows(`${directory} WHERE fingerprint=?`, id))[0]);
      send(client, 'registered', { id });
    }
    return;
  }
  if (type === 'dm:leave' && auth && client.userId === auth.uid) return revokeInbox(auth.uid);
  if (client.userId) return;
  if (type === 'dm:hello' && !sessions.has(client)) {
    const nonce = randomBytes(32).toString('hex');
    challenges.set(client, nonce);
    return send(client, 'challenge', { nonce, version: 2 });
  }
  if (type === 'dm:login' && valid(p?.id)) {
    const nonce = challenges.get(client);
    challenges.delete(client);
    if (!nonce) return;
    const [member] = await rows<{publicKey: string}>(bundle, p.id);
    const device = curveKey(p.device) ? p.device : null;
    const challenge = device ? `roguecord:inbox:v2:${nonce}:${device}` : `roguecord:inbox:v1:${nonce}`;
    if (!member || !await verifyAuthSignature(member.publicKey, Buffer.from(challenge), p.signature)) {
      return client.ws.close(4003, 'Not enrolled');
    }
    const [stock] = await rows<Stock>('SELECT * FROM dm_prekeys WHERE owner=?', p.id);
    if (client.ws.readyState !== 1) return;
    if (stock && stock.device !== device) return client.ws.close(4004, 'Different inbox device');
    if (device) devices.set(client, device);
    sessions.set(client, p.id);
    send(client, 'directory', await rows(directory));
    if (device && (!stock || stock.used >= 12)) send(client, 'refill', {});
    const pending = await rows(`SELECT sender, id, body FROM dm_queue WHERE recipient=? AND expires>?
      AND sender IN (SELECT fingerprint FROM ${members}) ORDER BY rowid`, p.id, Date.now());
    if (sessions.get(client) !== p.id) return;
    for (const packet of pending) send(client, 'packet', packet);
    return;
  }
  const sender = sessions.get(client);
  if (!sender) return;
  const device = devices.get(client);
  if (type === 'dm:publish' && device) {
    if (!Array.isArray(p?.keys) || p.keys.length !== 16 || !p.keys.every(curveKey) || new Set(p.keys).size !== 16) return;
    const batch = JSON.stringify(p.keys);
    const [member] = await rows<{publicKey: string}>(bundle, sender);
    if (!member || !await verifyAuthSignature(member.publicKey, Buffer.from(`roguecord:olm:v2:${sender}:${device}:${batch}`), p.signature)
      || sessions.get(client) !== sender) return;
    const changed = await run(`INSERT INTO dm_prekeys(owner,device,batch,signature)
      SELECT fingerprint,?,?,? FROM dm_members WHERE fingerprint=?
      ON CONFLICT(owner) DO UPDATE SET batch=excluded.batch, signature=excluded.signature, used=0
      WHERE device=excluded.device AND used>=12 AND batch<>excluded.batch`, device, batch, p.signature, sender);
    if (changed) {
      for (const [other, owner] of sessions) {
        if (owner !== sender || devices.get(other) === device) continue;
        sessions.delete(other);
        other.ws.close(4004, 'Different inbox device');
      }
      broadcast('member', (await rows(`${directory} WHERE fingerprint=?`, sender))[0]);
    }
    return;
  }
  if (type === 'dm:leave') {
    const [member] = await rows<{uid: string}>('SELECT uid FROM dm_members WHERE fingerprint=?', sender);
    if (member) await revokeInbox(member.uid);
    return;
  }
  if (!valid(p?.peer) || sender === p.peer) return;
  const peer = p.peer;
  if (type === 'dm:claim' && device && curveKey(p.device)) {
    const [stock] = await rows<Stock>(`UPDATE dm_prekeys SET used=used+1 WHERE owner=? AND device=? AND used<16
      AND (SELECT count(*) FROM ${members} WHERE fingerprint IN (?,?))=2 RETURNING *`, peer, p.device, peer, sender);
    if (stock?.used === 12) for (const [target, owner] of sessions) if (owner === peer) send(target, 'refill', {});
    return send(client, 'claimed', { peer, stock });
  }
  if (type === 'dm:key') return send(client, 'key', { peer, bundle: (await rows(bundle, peer))[0] });
  if (!valid(p.id)) return;
  const id = p.id;
  if (type === 'dm:ack') {
    await run('DELETE FROM dm_queue WHERE sender=? AND recipient=? AND id=?', peer, sender, id);
    return;
  }
  if (type !== 'dm:send' || typeof p.body !== 'string' || p.body.length > 49152 || !/^[A-Za-z0-9+/=]+$/.test(p.body)) return;
  const expires = Date.now() + day;
  // Admission and capacity checks are atomic, including concurrent sends and leave.
  const inserted = await run(`INSERT OR IGNORE INTO dm_queue SELECT ?,?,?,?,?
    WHERE (SELECT count(*) FROM ${members} WHERE fingerprint IN (?,?))=2
    AND (SELECT device FROM dm_prekeys WHERE owner=?) IS ?
    AND (SELECT device FROM dm_prekeys WHERE owner=?) IS ?
    AND (SELECT count(*) FROM dm_queue WHERE sender=?)<512
    AND (SELECT count(*) FROM dm_queue WHERE recipient=?)<512`,
    sender, peer, id, p.body, expires, sender, peer, sender, device ?? null, peer, device ? (curveKey(p.device) ? p.device : '') : null, sender, peer);
  if (!inserted) {
    const [existing] = await rows<{expires: number}>('SELECT expires FROM dm_queue WHERE sender=? AND recipient=? AND id=?', sender, peer, id);
    const full = (await rows(`SELECT 1 FROM ${members} WHERE fingerprint IN (?,?)`, sender, peer)).length === 2;
    return send(client, 'status', { id, peer, expires: existing?.expires, error: existing ? undefined : full ? 'Inbox full' : 'No route to user' });
  }
  send(client, 'status', { id, peer, expires });
  for (const [target, owner] of sessions) {
    if (owner === peer && devices.get(target) === (device ? p.device : undefined)) send(target, 'packet', { sender, id, body: p.body });
  }
}
