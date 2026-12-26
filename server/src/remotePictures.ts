import { createHash } from 'node:crypto';
import { lookup as resolveName, type LookupAddress } from 'node:dns';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import path from 'node:path';
import { dataDir } from './db';
import { PICTURE_EXTENSIONS, pictureType, type PictureType } from './pictures';

const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIME_LIMIT_MS = 10_000;
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_AT_ONCE = 6;
const MAX_WAITING = 200;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const MAX_CACHE_FILES = 5000;
const directory = path.join(dataDir, 'remote-pictures');

const special = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) special.addSubnet(address, bits, 'ipv4');
// Documentation, and ways to write an IPv4 address: Teredo and 6to4.
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) special.addSubnet(address, bits, 'ipv6');
const publicIpv6 = new BlockList();
publicIpv6.addSubnet('2000::', 3, 'ipv6');

/** Whether an address belongs to the public internet, and not to this computer or a network around it. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !special.check(address, 'ipv4');
  return version === 6 && publicIpv6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

type Rules = { isAllowed: (address: string) => boolean; anyPort?: boolean };
const PUBLIC_ONLY: Rules = { isAllowed: isPublicAddress };

/** Resolves names itself, so that the address that was checked is the one that is used. */
const lookupWith = ({ isAllowed }: Rules): LookupFunction => (host, options, done) => {
  resolveName(host, { ...options, all: true }, (error, found) => {
    const allowed = error ? [] : (found as LookupAddress[]).filter(({ address }) => isAllowed(address));
    if (!allowed.length) return done(error ?? new Error('This address is not on the internet'), '', 4);
    if (options.all) done(null, allowed);
    else done(null, allowed[0]!.address, allowed[0]!.family);
  });
};

function request(address: URL, rules: Rules, signal: AbortSignal): Promise<http.IncomingMessage> {
  const { protocol, port, username, password } = address;
  const host = address.hostname.replace(/^\[|\]$/g, '');
  if ((protocol !== 'http:' && protocol !== 'https:') || username || password) throw new Error('Not a web address');
  if (port && !rules.anyPort) throw new Error('Only the usual ports are allowed');
  // An address instead of a name is not looked up.
  if (isIP(host) && !rules.isAllowed(host)) throw new Error('This address is not on the internet');
  return new Promise((resolve, reject) => {
    (protocol === 'https:' ? https : http).get(address, {
      agent: false, signal, lookup: lookupWith(rules), maxHeaderSize: 16 * 1024,
      headers: { Accept: 'image/png,image/jpeg,image/gif,image/webp', 'Accept-Encoding': 'identity', 'User-Agent': 'Mozilla/5.0 (compatible; picture preview)' }
    }, resolve).on('error', reject);
  });
}

/** Loads a picture from the internet. Everything about its address and its answer is untrusted. */
export async function fetchPicture(address: string, rules = PUBLIC_ONLY): Promise<{ data: Buffer; type: PictureType }> {
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  let url = new URL(address);
  for (let hops = 0; ; hops++) {
    const response = await request(url, rules, signal);
    try {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        if (hops >= MAX_REDIRECTS) throw new Error('Too many redirects');
        url = new URL(response.headers.location, url);
        continue;
      }
      if (status !== 200) throw new Error(`Status ${status}`);
      if (Number(response.headers['content-length']) > MAX_PICTURE_BYTES) throw new Error('Too large');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_PICTURE_BYTES) throw new Error('Too large');
        chunks.push(chunk);
        // The first bytes already say whether it is one.
        if (size >= 12 && size - chunk.length < 12 && !pictureType(Buffer.concat(chunks))) throw new Error('Not a picture');
      }
      const data = Buffer.concat(chunks);
      const type = pictureType(data);
      if (!type) throw new Error('Not a picture');
      return { data, type };
    } finally {
      response.destroy();
    }
  }
}

class BusyError extends Error {}
const loading = new Map<string, Promise<string | null>>();
const failed = new Map<string, number>();
const waiting: Array<() => void> = [];
let active = 0;

async function inTurn<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_AT_ONCE) {
    if (waiting.length >= MAX_WAITING) throw new BusyError('Too many pictures at once');
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else active++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** Removes the pictures that were loaded first when there are too many. */
async function trimCache() {
  const files = await Promise.all((await fs.readdir(directory)).map(async (name) => {
    const { size, mtimeMs } = await fs.stat(path.join(directory, name));
    return { name, size, mtimeMs };
  }));
  let bytes = files.reduce((sum, { size }) => sum + size, 0);
  let count = files.length;
  if (bytes <= MAX_CACHE_BYTES && count <= MAX_CACHE_FILES) return;
  for (const { name, size } of files.sort((left, right) => left.mtimeMs - right.mtimeMs)) {
    if (bytes <= MAX_CACHE_BYTES * 0.8 && count <= MAX_CACHE_FILES * 0.8) break;
    await fs.rm(path.join(directory, name), { force: true });
    bytes -= size;
    count--;
  }
}

async function findCached(name: string): Promise<string | null> {
  for (const extension of Object.values(PICTURE_EXTENSIONS)) {
    const file = path.join(directory, `${name}.${extension}`);
    if (await fs.access(file).then(() => true, () => false)) return file;
  }
  return null;
}

/** The file with a picture from the internet, which is loaded once and then kept. Null if there is none to show. */
export function getRemotePicture(address: string, load = fetchPicture): Promise<string | null> {
  const running = loading.get(address);
  if (running) return running;
  const name = createHash('sha256').update(address).digest('hex');
  const task = (async () => {
    const cached = await findCached(name);
    if (cached) return cached;
    if ((failed.get(address) ?? 0) > Date.now()) return null;
    try {
      const { data, type } = await inTurn(() => load(address));
      const file = path.join(directory, `${name}.${PICTURE_EXTENSIONS[type]}`);
      await fs.mkdir(directory, { recursive: true });
      // Another request must not find half a picture.
      await fs.writeFile(`${file}.part`, data);
      await fs.rename(`${file}.part`, file);
      await trimCache().catch(() => {});
      return file;
    } catch (error) {
      if (failed.size > 2000) failed.clear();
      if (!(error instanceof BusyError)) failed.set(address, Date.now() + RETRY_AFTER_MS);
      return null;
    }
  })().finally(() => loading.delete(address));
  loading.set(address, task);
  return task;
}
