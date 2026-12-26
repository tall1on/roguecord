import { contentBytes, MAX_CONTENT_BYTES, cleanFileName, packText } from '../../utils/inboxContent';
import { decryptFile, detectMedia, encryptedSize, encryptFile } from '../../utils/inboxFiles';
import type { Changes } from '../../utils/inboxRatchet';
import { isId, type MessageRef, type SharedFile } from '../../utils/inboxTypes';
import { sendAction } from './actions';
import { findKept, keepFile, usedSpace } from './fileStore';
import { sendLetter } from './letters';
import { ask, enqueue, history, inbox, post, routes, save, send, type Route } from './state';

const PART = 512 * 1024;

function toBase64(bytes: Uint8Array) {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(parts.join(''));
}
const routeTo = (server: string) => [...routes.values()].find(route => route.serverId === server && route.members.size > 0);

/** Servers that together reach everybody, as few as possible. */
function chooseRoutes(members: string[], size: number): Route[] {
  const left = new Set(members.filter(member => member !== inbox.mailbox.id));
  const open = [...routes.values()].filter(({ features, serverId }) => serverId && features?.files);
  const fitting = open.filter(({ features }) => features!.files!.max >= size);
  const chosen: Route[] = [];
  while (left.size) {
    const reach = (route: Route) => [...left].filter(member => route.members.has(member)).length;
    const best = fitting.filter(route => reach(route)).sort((a, b) => reach(b) - reach(a))[0];
    if (!best) {
      const tooBig = open.some(route => reach(route));
      throw new Error(tooBig ? 'This file is too big for the servers you share.' : 'No server that you share takes files right now.');
    }
    chosen.push(best);
    for (const member of best.members.keys()) left.delete(member);
  }
  return chosen;
}

export type Upload = {
  token: string; members: string[]; file: File; text: string;
  /** A small picture for older versions, and to look at until the file is here. */
  image?: string; width?: number; height?: number; reply?: MessageRef;
};
const uploads = new Map<string, { cancelled: boolean }>();
export const cancelUpload = (token: string) => {
  const upload = uploads.get(token);
  if (upload) upload.cancelled = true;
};

/** One after the other, so that files arrive in their order. */
let uploading: Promise<unknown> = Promise.resolve();
/** Runs next to everything else, so that messages do not wait for a big file. */
export function upload(upload: Upload) {
  if (uploads.has(upload.token)) return;
  const state = { cancelled: false };
  uploads.set(upload.token, state);
  uploading = uploading.then(() => run(upload, state));
}
async function run({ token, members, file, text, image, width, height, reply }: Upload, state: { cancelled: boolean }) {
  const places: SharedFile['places'] = [];
  try {
    if (state.cancelled) throw new Error('Cancelled');
    if (!file.size) throw new Error('This file is empty.');
    const chosen = chooseRoutes(members, encryptedSize(file.size));
    const { data, key, hash } = await encryptFile(file);
    const total = data.length * chosen.length;
    let loaded = 0;
    let expires = Infinity;
    for (const route of chosen) {
      const ready = await ask(route, 'file_begin', { size: data.length });
      if (!isId(ready.name)) throw new Error('The server refused this.');
      places.push({ server: route.serverId!, name: ready.name });
      expires = Math.min(expires, Number(ready.expires) || Date.now());
      for (let offset = 0; offset < data.length; offset += PART) {
        if (state.cancelled) throw new Error('Cancelled');
        const part = data.subarray(offset, offset + PART);
        await ask(route, 'file_write', { name: ready.name, offset, data: toBase64(part) }, 60_000);
        loaded += part.length;
        post('transfer', { key: token, loaded, total });
      }
    }
    if (state.cancelled) throw new Error('Cancelled');
    const shared: SharedFile = { name: cleanFileName(file.name), size: file.size, key, hash, places, expires, width, height };
    await keepFile(shared, data);
    await enqueue(async () => {
      const written = { text, image, reply, file: shared };
      if (contentBytes(packText(written, members, Date.now())) > MAX_CONTENT_BYTES) written.image = undefined;
      const letter = await sendLetter(members, written);
      if (!letter) throw new Error('This message cannot be sent.');
    });
    post('uploaded', { token });
  } catch (error) {
    deleteStored({ places });
    post('uploaded', { token, error: state.cancelled ? '' : error instanceof Error ? error.message : 'The upload failed.' });
  } finally {
    uploads.delete(token);
  }
}

export function deleteStored({ places }: Pick<SharedFile, 'places'>) {
  for (const { server, name } of places) {
    const route = routeTo(server);
    // Otherwise the server deletes it when its time is over.
    try { if (route) send(route, 'file_delete', { name }); } catch { /* Offline. */ }
  }
}

async function download(route: Route, name: string, size: number, key: string) {
  const data = new Uint8Array(size);
  let loaded = 0;
  while (loaded < size) {
    const { data: encoded } = await ask(route, 'file_read', { name, offset: loaded }, 60_000);
    const part = atob(typeof encoded === 'string' ? encoded : '');
    if (!part.length || loaded + part.length > size) throw new Error('This is not the file that was sent.');
    for (let i = 0; i < part.length; i++) data[loaded + i] = part.charCodeAt(i);
    loaded += part.length;
    post('transfer', { key, loaded, total: size });
  }
  return data;
}

const loading = new Set<string>();
/** Servers give out one file at a time. */
let downloads: Promise<unknown> = Promise.resolve();
/** Gets the file of a message and shows it to the page. */
export async function openFile(key: string) {
  const letter = history.get(key);
  const file = letter?.file;
  if (!letter || !file || loading.has(key)) return;
  loading.add(key);
  try {
    // Without storage, files still come from the servers.
    let data = await findKept(file).catch(() => undefined);
    let plain = data && await decryptFile(data, file).catch(() => undefined);
    if (!plain) {
      if (file.expires < Date.now()) throw new Error('The servers deleted this file, and it is not on this device.');
      let problem: unknown = new Error('Connect to a server you share to get this file.');
      for (const { server, name } of file.places) {
        const route = routeTo(server);
        if (!route) continue;
        try {
          const next = downloads.then(() => download(route, name, encryptedSize(file.size), key));
          downloads = next.catch(() => {});
          data = await next;
          plain = await decryptFile(data, file);
          break;
        } catch (error) { problem = error; }
      }
      if (!plain || !data) throw problem;
      if (await keepFile(file, data)) tellKept(key);
      usedSpace().then(space => post('space', space), () => {});
    }
    const { type, kind } = detectMedia(plain);
    post('file', { key, kind, blob: new Blob([plain], { type }) });
  } catch (error) {
    post('file', { key, error: error instanceof Error ? error.message : 'Could not load this file.' });
  } finally {
    loading.delete(key);
  }
}

/** The sender deletes the file from the servers when everybody has it. */
function tellKept(key: string) {
  void enqueue(async () => {
    const letter = history.get(key);
    if (!letter || letter.deleted || letter.imported || letter.awaiting) return;
    const own = letter.sender === inbox.mailbox.id;
    await sendAction({ kind: 'got', ref: letter.id }, { members: own ? [] : [letter.sender], synced: own, subject: `got:${key}` });
  });
}
export async function confirmKept(sender: string, device: unknown, content: any, changes: Changes) {
  const letter = isId(content.ref) ? history.get(`${inbox.mailbox.id}:${content.ref}`) : undefined;
  const awaiting = letter?.awaiting?.filter(entry => entry !== `${sender}:${device}`);
  if (!letter?.file || !awaiting || awaiting.length === letter.awaiting!.length) return inbox.ratchet.commit(changes);
  letter.awaiting = awaiting;
  await save(letter, changes);
  if (!awaiting.length) deleteStored(letter.file);
}
