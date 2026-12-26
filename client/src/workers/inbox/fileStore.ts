import type { SharedFile } from '../../utils/inboxTypes';

// Encrypted files that this device keeps, so that they stay after the servers deleted them. The keys are only in the messages.
// All identities of this device share it: a file is found by its hash.
type Kept = { data: Uint8Array<ArrayBuffer>; used: number; size: number };

let limit = 0;
let opened: Promise<IDBDatabase> | undefined;

function done<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function open() {
  return opened ??= (() => {
    const request = indexedDB.open('roguecord.inboxFiles', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('files');
      // Sizes and times of use alone, to not read all files for them.
      request.result.createObjectStore('list');
    };
    return done(request).catch(error => { opened = undefined; throw error; });
  })();
}
async function change(run: (files: IDBObjectStore, list: IDBObjectStore) => void) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(['files', 'list'], 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    run(transaction.objectStore('files'), transaction.objectStore('list'));
  });
}
const drop = (hashes: string[]) => change((files, list) => {
  for (const hash of hashes) {
    files.delete(hash);
    list.delete(hash);
  }
});

type Entry = Omit<Kept, 'data'> & { hash: string };
async function entries(): Promise<Entry[]> {
  const list = (await open()).transaction('list').objectStore('list');
  const [hashes, values] = await Promise.all([done(list.getAllKeys()), done(list.getAll())]);
  return hashes.map((hash, index) => ({ hash: String(hash), ...values[index] }));
}
export const usedSpace = async () => (await entries()).reduce((sum, { size }) => sum + size, 0);

/** Removes the files that were not used for the longest time until `size` more bytes fit. */
async function makeRoom(size: number) {
  const all = (await entries()).sort((a, b) => a.used - b.used);
  let used = all.reduce((sum, entry) => sum + entry.size, 0);
  const old: string[] = [];
  for (const entry of all) {
    if (used + size <= limit) break;
    old.push(entry.hash);
    used -= entry.size;
  }
  if (old.length) await drop(old);
}
export async function setLimit(bytes: number) {
  limit = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  await makeRoom(0);
}

/** Returns whether the file is on this device now. */
export async function keepFile({ hash }: SharedFile, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (data.length > limit) return false;
  try {
    await makeRoom(data.length);
    await change((files, list) => {
      files.put(data, hash);
      list.put({ size: data.length, used: Date.now() }, hash);
    });
    return true;
  } catch (error) {
    // The storage of the browser can be full before the limit.
    console.warn('Could not keep a file on this device:', error);
    return false;
  }
}
export async function findKept({ hash }: SharedFile): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const data: Uint8Array<ArrayBuffer> | undefined = await done((await open()).transaction('files').objectStore('files').get(hash));
  if (data) await change((_, list) => list.put({ size: data.length, used: Date.now() }, hash));
  return data;
}
export const dropFile = ({ hash }: SharedFile) => drop([hash]).catch(error => console.warn('Could not delete a file:', error));
