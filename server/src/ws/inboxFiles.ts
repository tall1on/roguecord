import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { createAttemptLimit } from '../attemptLimit';
import { dataDir, db } from '../db';
import { getInboxSettings } from '../models';
import type { ClientConnection } from './connectionManager';

// Files between members. They are encrypted before they get here, and the key is only in the messages, so this sees a size and
// a time. Whoever knows the random name can read a file; only its owner can write or delete it.
// Always in the data folder, also with S3: they are written and read in small parts, and gone after some days.

const MB = 1024 * 1024;
const PART = 512 * 1024;
const PART_BASE64 = Math.ceil(PART / 3) * 4;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const UNFINISHED_LIFETIME = HOUR;
const MAX_FILES = 500;
const MAX_UNFINISHED = 4;
const MIN_FREE_DISK = 512 * MB;
/** The app encrypts pieces of 256 KB, each with a tag of 16 bytes. */
const encryptedSize = (size: number) => size + Math.ceil(size / (256 * 1024)) * 16;

const directory = join(dataDir, 'inbox-files');
const pathOf = (name: string) => join(directory, name);
const isName = (name: unknown): name is string => typeof name === 'string' && /^[a-f0-9]{64}$/.test(name);
type StoredFile = { name: string; owner: string; size: number; received: number; expires: number };

const uploadsStarted = createAttemptLimit({ max: 60, windowMs: 10 * 60_000 });
/** Files that are written, and clients that read, right now. */
const writing = new Set<string>();
const reading = new Set<ClientConnection>();

/** What the apps offer, sent to every inbox. */
export async function inboxFeatures() {
  const { files, file_size, file_days, calls } = await getInboxSettings();
  return { files: files ? { max: encryptedSize(file_size * MB), days: file_days } : null, calls };
}

const find = async (name: unknown) => isName(name) ? db.get<StoredFile>('SELECT name, owner, size, received, expires FROM dm_files WHERE name=?', [name]) : undefined;

async function remove(where: string, args: unknown[]) {
  const gone = await db.all<{ name: string }>(`DELETE FROM dm_files WHERE ${where} RETURNING name`, args);
  for (const { name } of gone) await rm(pathOf(name), { force: true });
}
/** When somebody leaves the server. */
export const forgetFiles = (owner: string) => remove('owner=?', [owner]);

/** Deletes what is too old or was never finished, and files that nothing knows about. */
export async function pruneInboxFiles(now = Date.now()) {
  await remove('expires<=?', [now]);
  const names = await readdir(directory).catch(() => [] as string[]);
  const known = new Set((await db.all<{ name: string }>('SELECT name FROM dm_files')).map(({ name }) => name));
  for (const name of names) if (isName(name) && !known.has(name)) await rm(pathOf(name), { force: true });
}
export function startInboxFiles() {
  const prune = () => pruneInboxFiles().catch((error) => console.error('Could not clean up private files:', error));
  void prune();
  setInterval(prune, HOUR).unref();
}

const hasDiskSpace = async (size: number) => {
  const disk = await statfs(directory).catch(() => null);
  return !disk || disk.bavail * disk.bsize - size >= MIN_FREE_DISK;
};

async function begin(owner: string, size: unknown): Promise<object | string> {
  const { files, file_size, file_quota } = await getInboxSettings();
  if (!files) return 'This server does not take files.';
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 17) return 'Invalid file.';
  if (size > encryptedSize(file_size * MB)) return `Files can have at most ${file_size} MB on this server.`;
  if (!uploadsStarted.start(owner)) return 'Too many files at once. Try again in a few minutes.';
  await mkdir(directory, { recursive: true });
  if (!await hasDiskSpace(size)) return 'This server has no space for files left.';
  const name = randomBytes(32).toString('hex');
  const now = Date.now();
  // One statement, so that many at once cannot get around the limits.
  const added = await db.run(`INSERT INTO dm_files(name, owner, size, created, expires) SELECT ?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM dm_members WHERE fingerprint=?)
    AND (SELECT coalesce(sum(size),0) FROM dm_files WHERE owner=?)+?<=?
    AND (SELECT count(*) FROM dm_files WHERE owner=?)<${MAX_FILES}
    AND (SELECT count(*) FROM dm_files WHERE owner=? AND received<size)<${MAX_UNFINISHED}`,
    [name, owner, size, now, now + UNFINISHED_LIFETIME, owner, owner, size, encryptedSize(file_quota * MB), owner, owner]);
  if (!added) return `Your space for private files on this server is used up. Each member has ${file_quota} MB until files are received or deleted.`;
  return { name, expires: now + (await getInboxSettings()).file_days * DAY };
}

async function write(owner: string, name: unknown, offset: unknown, data: unknown): Promise<object | string> {
  const file = await find(name);
  if (!file || file.owner !== owner || file.received >= file.size || file.expires <= Date.now()) return 'This upload does not exist anymore.';
  if (typeof data !== 'string' || !data || data.length > PART_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 'Invalid file.';
  const bytes = Buffer.from(data, 'base64');
  if (offset !== file.received || !bytes.length || file.received + bytes.length > file.size) return 'Invalid file.';
  if (writing.has(file.name)) return 'This part is already on its way.';
  writing.add(file.name);
  try {
    const handle = await open(pathOf(file.name), file.received ? 'r+' : 'w');
    try { await handle.write(bytes, 0, bytes.length, file.received); } finally { await handle.close(); }
    const received = file.received + bytes.length;
    const isDone = received === file.size;
    const expires = isDone ? Date.now() + (await getInboxSettings()).file_days * DAY : Date.now() + UNFINISHED_LIFETIME;
    if (!await db.run('UPDATE dm_files SET received=?, expires=? WHERE name=? AND received=?', [received, expires, file.name, file.received])) {
      // Deleted meanwhile.
      if (!await find(file.name)) await rm(pathOf(file.name), { force: true });
      return 'This upload does not exist anymore.';
    }
    return { received };
  } finally {
    writing.delete(file.name);
  }
}

async function read(client: ClientConnection, name: unknown, offset: unknown): Promise<object | string> {
  const file = await find(name);
  if (!file || file.received < file.size || file.expires <= Date.now()) return 'The server does not have this file anymore.';
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset >= file.size) return 'Invalid file.';
  if (reading.has(client)) return 'Another file is loading.';
  reading.add(client);
  try {
    const buffer = Buffer.alloc(Math.min(PART, file.size - offset));
    const handle = await open(pathOf(file.name), 'r');
    try {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return { data: buffer.toString('base64', 0, bytesRead), size: file.size };
    } finally { await handle.close(); }
  } catch {
    return 'The server does not have this file anymore.';
  } finally {
    reading.delete(client);
  }
}

const ANSWERS: Record<string, string> = { file_begin: 'file_ready', file_write: 'file_written', file_read: 'file_part' };

/** Everything about files that arrives through an inbox which belongs to `owner`. */
export async function handleInboxFile(client: ClientConnection, owner: string, type: string, p: any) {
  if (type === 'file_delete') {
    if (isName(p?.name)) await remove('name=? AND owner=?', [p.name, owner]);
    return;
  }
  const answer = ANSWERS[type];
  if (!answer || typeof p?.request !== 'string' || p.request.length > 40) return;
  const result = type === 'file_begin' ? await begin(owner, p.size)
    : type === 'file_write' ? await write(owner, p.name, p.offset, p.data) : await read(client, p.name, p.offset);
  if (client.ws.readyState !== 1) return;
  const [name, payload] = typeof result === 'string' ? ['refused', { error: result }] : [answer, result];
  client.ws.send(JSON.stringify({ type: `dm:${name}`, payload: { request: p.request, ...payload } }));
}
