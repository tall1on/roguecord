import { randomBytes } from 'node:crypto';
import { db } from '../db';
import { keyId, refuseHost, verifyAuthSignature } from '../authKeys';
import type { ClientConnection } from './connectionManager';
import { inboxSettingsChanged } from '../signals';
import { endCalls, handleInboxCall, leaveCalls } from './inboxCalls';
import { forgetFiles, handleInboxFile, inboxFeatures } from './inboxFiles';
import { startWatching, stopWatching } from './watch';

const guild = new Map<ClientConnection, { uid: string; key: string }>();
const sessions = new Map<ClientConnection, string>();
const devices = new WeakMap<ClientConnection, string>();
const curveKey = (key: unknown): key is string => typeof key === 'string' && /^[a-zA-Z0-9+/]{43}$/.test(key);
type Stock = { device: string; batch: string; signature: string; used: number };
const stockColumns = 'device, batch, signature, used';
const challenges = new WeakMap<ClientConnection, { nonce: string; serverId?: string }>();
// Separate limits, so that one sender or one abandoned device cannot fill up a whole inbox.
const maxPerSender = 256;
const maxPerDevice = 2048;
const maxSent = 4096;
const deviceLifetime = 30 * 24 * 60 * 60 * 1000;
const pruneInterval = 60 * 60 * 1000;
let prunedAt = 0;
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const members = `dm_members m JOIN users u ON u.id=m.uid AND u.public_key_id=m.fingerprint`;
const directory = `SELECT fingerprint AS id, username AS name, device FROM ${members} LEFT JOIN dm_prekeys ON owner=fingerprint`;
const bundle = `SELECT fingerprint AS id, public_key AS publicKey, kem, proof FROM ${members} WHERE fingerprint=?`;

function rows<T>(sql: string, ...args: unknown[]) {
  return db.all<T>(sql, args);
}
function run(sql: string, ...args: unknown[]) {
  return db.run(sql, args);
}
function send(client: ClientConnection, type: string, payload: unknown) {
  if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: `dm:${type}`, payload }));
}
function broadcast(type: string, payload: unknown) {
  for (const client of sessions.keys()) send(client, type, payload);
}

inboxSettingsChanged.on(() => {
  inboxFeatures().then((features) => broadcast('features', features)).catch((error) => console.error('Could not announce the inbox settings:', error));
});

/** All connected devices of a person. */
const sessionsOf = (owner: string) => [...sessions].flatMap(([client, id]) => id === owner ? [client] : []);

const touch = (owner: string, device: string, now: number) =>
  run('UPDATE dm_prekeys SET seen=? WHERE owner=? AND device=?', now, owner, device);

/** Forgets devices that were not used for 30 days, with the messages that still wait for them. */
export async function pruneInbox(now = Date.now()) {
  prunedAt = now;
  for (const [client, owner] of sessions) {
    const device = devices.get(client);
    if (device) await touch(owner, device, now);
  }
  if (await run('DELETE FROM dm_prekeys WHERE seen<?', now - deviceLifetime)) {
    await run(`DELETE FROM dm_queue WHERE device<>'' AND NOT EXISTS
      (SELECT 1 FROM dm_prekeys WHERE owner=dm_queue.recipient AND dm_prekeys.device=dm_queue.device)`);
  }
}

export async function revokeInbox(uid: string) {
  for (const [client, auth] of guild) if (auth.uid === uid) guild.delete(client);
  const [old] = await rows<{fingerprint: string}>('DELETE FROM dm_members WHERE uid=? RETURNING fingerprint', uid);
  if (!old) return;
  const id = old.fingerprint;
  for (const [client, owner] of sessions) if (owner === id) {
    sessions.delete(client);
    stopWatching(client);
    client.ws.close(4003, 'Membership ended');
  }
  await run('DELETE FROM dm_queue WHERE sender=? OR recipient=?', id, id);
  endCalls(id);
  await forgetFiles(id);
  broadcast('removed', { id });
}

export async function enableInbox(client: ClientConnection, uid: string, key: string) {
  if ((await rows('SELECT 1 FROM dm_members WHERE uid=? AND fingerprint<>?', uid, keyId(key))).length) await revokeInbox(uid);
  if (client.ws.readyState !== 1) return;
  guild.set(client, { uid, key });
}

export function disconnectInbox(client: ClientConnection) {
  leaveCalls(client);
  guild.delete(client);
  sessions.delete(client);
  stopWatching(client);
  devices.delete(client);
  challenges.delete(client);
}

// Dedicated inbox sockets never acquire a guild userId or touch voice. One that watches the server makes its owner online.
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
  if (type === 'dm:leave' && auth && client.userId === auth.uid) {
    // Updated apps remove their own device through the inbox connection. This only clears a membership without devices.
    if (p?.unused === true && (await rows('SELECT 1 FROM dm_prekeys WHERE owner=? LIMIT 1', keyId(auth.key))).length) return;
    return revokeInbox(auth.uid);
  }
  if (client.userId) return;
  if (type === 'dm:hello' && !sessions.has(client)) {
    const nonce = randomBytes(32).toString('hex');
    const serverId = (await rows<{id: string}>('SELECT id FROM servers LIMIT 1'))[0]?.id;
    challenges.set(client, { nonce, serverId });
    return send(client, 'challenge', { nonce, serverId, version: 2 });
  }
  if (type === 'dm:login' && valid(p?.id)) {
    const pending = challenges.get(client);
    challenges.delete(client);
    if (!pending) return;
    const { nonce, serverId } = pending;
    const refusal = refuseHost(p.host);
    if (refusal) return client.ws.close(4004, refusal.slice(0, 120));
    const [member] = await rows<{publicKey: string}>(bundle, p.id);
    const device = curveKey(p.device) ? p.device : null;
    const challenge = p.host !== undefined ? JSON.stringify(['roguecord:inbox:v3', p.host, serverId, nonce, device])
      : device ? `roguecord:inbox:v2:${nonce}:${device}` : `roguecord:inbox:v1:${nonce}`;
    if (!member || !await verifyAuthSignature(member.publicKey, Buffer.from(challenge), p.signature)) {
      return client.ws.close(4003, 'Not enrolled');
    }
    const now = Date.now();
    if (device) await touch(p.id, device, now);
    if (now - prunedAt > pruneInterval) await pruneInbox(now);
    const [stock] = await rows<Stock>(`SELECT ${stockColumns} FROM dm_prekeys WHERE owner=? AND device=?`, p.id, device);
    if (client.ws.readyState !== 1) return;
    if (device) devices.set(client, device);
    sessions.set(client, p.id);
    send(client, 'directory', await rows(directory));
    if (device) send(client, 'features', await inboxFeatures());
    if (device && (!stock || stock.used >= 12)) send(client, 'refill', {});
    const waiting = await rows(`SELECT sender, id, body FROM dm_queue WHERE recipient=? AND device=?
      AND sender IN (SELECT fingerprint FROM ${members}) ORDER BY rowid`, p.id, device ?? '');
    if (sessions.get(client) !== p.id) return;
    for (const packet of waiting) send(client, 'packet', packet);
    return;
  }
  const sender = sessions.get(client);
  if (!sender) return;
  const device = devices.get(client);
  if (type === 'dm:watch') {
    const [member] = await rows<{uid: string}>(`SELECT uid FROM ${members} WHERE fingerprint=?`, sender);
    client.threads = p?.threads === true;
    if (member && sessions.get(client) === sender && client.ws.readyState === 1) await startWatching(client, member.uid);
    return;
  }
  if (type.startsWith('dm:file_')) return handleInboxFile(client, sender, type.slice(3), p);
  if (type.startsWith('dm:call_')) {
    return handleInboxCall({ client, owner: sender, device, sessionsOf }, type.slice(3), p, async peer =>
      (await rows(`SELECT 1 FROM ${members} WHERE fingerprint IN (?,?)`, sender, peer)).length === 2);
  }
  if (type === 'dm:publish' && device) {
    if (!Array.isArray(p?.keys) || p.keys.length !== 16 || !p.keys.every(curveKey) || new Set(p.keys).size !== 16) return;
    const batch = JSON.stringify(p.keys);
    const [member] = await rows<{publicKey: string}>(bundle, sender);
    if (!member || !await verifyAuthSignature(member.publicKey, Buffer.from(`roguecord:olm:v2:${sender}:${device}:${batch}`), p.signature)
      || sessions.get(client) !== sender) return;
    const changed = await run(`INSERT INTO dm_prekeys(owner,device,batch,signature,seen)
      SELECT fingerprint,?,?,?,? FROM dm_members WHERE fingerprint=?
      ON CONFLICT(owner,device) DO UPDATE SET batch=excluded.batch, signature=excluded.signature, used=0
      WHERE used>=12 AND batch<>excluded.batch`, device, batch, p.signature, Date.now(), sender);
    if (changed) {
      broadcast('member', (await rows(`${directory} WHERE fingerprint=? AND device=?`, sender, device))[0]);
    }
    return;
  }
  if (type === 'dm:leave') {
    if (device) {
      await run('DELETE FROM dm_prekeys WHERE owner=? AND device=?', sender, device);
      await run('DELETE FROM dm_queue WHERE recipient=? AND device=?', sender, device);
      const others = await rows(`${directory} WHERE fingerprint=? AND device IS NOT NULL`, sender);
      if (others.length) {
        // The user's other devices stay, with the messages that wait for them.
        for (const [target, owner] of sessions) if (owner === sender && devices.get(target) === device) {
          sessions.delete(target);
          stopWatching(target);
          target.ws.close(4003, 'Membership ended');
        }
        broadcast('removed', { id: sender });
        for (const other of others) broadcast('member', other);
        return;
      }
    }
    const [member] = await rows<{uid: string}>('SELECT uid FROM dm_members WHERE fingerprint=?', sender);
    if (member) await revokeInbox(member.uid);
    return;
  }
  if (!valid(p?.peer) || (sender === p.peer && !device)) return;
  const peer = p.peer;
  const required = sender === peer ? 1 : 2;
  if (sender === peer && p.device === device && (type === 'dm:claim' || type === 'dm:send')) return;
  if (type === 'dm:claim' && device && curveKey(p.device)) {
    const [stock] = await rows<Stock>(`UPDATE dm_prekeys SET used=used+1 WHERE owner=? AND device=? AND used<16
      AND (SELECT count(*) FROM ${members} WHERE fingerprint IN (?,?))=? RETURNING ${stockColumns}`, peer, p.device, peer, sender, required);
    if (stock?.used === 12) for (const [target, owner] of sessions) {
      if (owner === peer && devices.get(target) === p.device) send(target, 'refill', {});
    }
    return send(client, 'claimed', { peer, stock });
  }
  if (type === 'dm:key') return send(client, 'key', { peer, bundle: (await rows(bundle, peer))[0] });
  if (!valid(p.id)) return;
  const id = p.id;
  if (type === 'dm:ack') {
    await run('DELETE FROM dm_queue WHERE sender=? AND recipient=? AND id=? AND device=?', peer, sender, id, device ?? '');
    return;
  }
  if (type !== 'dm:send' || typeof p.body !== 'string' || p.body.length > 49152 || !/^[A-Za-z0-9+/=]+$/.test(p.body)) return;
  const destination = device && curveKey(p.device) ? p.device : '';
  if (device && !destination) return;
  const enrolled = device
    ? 'EXISTS (SELECT 1 FROM dm_prekeys WHERE owner=? AND device=?)'
    : 'NOT EXISTS (SELECT 1 FROM dm_prekeys WHERE owner=?)';
  const endpoints = device ? [sender, device, peer, destination] : [sender, peer];
  // Admission and capacity checks are atomic, including concurrent sends and leave.
  const inserted = await run(`INSERT OR IGNORE INTO dm_queue(sender,recipient,id,body,device) SELECT ?,?,?,?,?
    WHERE (SELECT count(*) FROM ${members} WHERE fingerprint IN (?,?))=?
    AND ${enrolled} AND ${enrolled}
    AND (SELECT count(*) FROM dm_queue WHERE sender=?)<${maxSent}
    AND (SELECT count(*) FROM dm_queue WHERE recipient=? AND device=?)<${maxPerDevice}
    AND (SELECT count(*) FROM dm_queue WHERE sender=? AND recipient=? AND device=?)<${maxPerSender}`,
    sender, peer, id, p.body, destination, sender, peer, required, ...endpoints,
    sender, peer, destination, sender, peer, destination);
  if (!inserted) {
    const [existing] = await rows('SELECT 1 FROM dm_queue WHERE sender=? AND recipient=? AND id=? AND device=?', sender, peer, id, destination);
    const full = (await rows(`SELECT 1 FROM ${members} WHERE fingerprint IN (?,?)`, sender, peer)).length === required;
    return send(client, 'status', { id, peer, device: destination, accepted: !!existing, error: existing ? undefined : full ? 'Inbox full' : 'No route to user' });
  }
  send(client, 'status', { id, peer, device: destination, accepted: true });
  for (const [target, owner] of sessions) {
    if (owner === peer && devices.get(target) === (device ? p.device : undefined)) send(target, 'packet', { sender, id, body: p.body });
  }
}
