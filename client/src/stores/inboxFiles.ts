import { reactive, watch } from 'vue';
import type { MediaKind } from '../utils/inboxFiles';
import type { MessageRef } from '../utils/inboxTypes';
import { prepareInboxImage } from '../utils/imageWorkerClient';
import { storedRef } from '../utils/preferences';

/** What this device keeps of received files, in megabytes. */
export const keptFilesLimit = storedRef('settings:privateFilesMb', 500);

type Progress = { loaded: number; total: number };
/** `url` only works in this window, and only pictures, videos and sounds have a type that a browser shows. */
export type OpenedFile = Progress & { url?: string; blob?: Blob; kind?: MediaKind | null; error?: string };
export type PendingUpload = Progress & { token: string; thread: string; file: File; text: string; reply?: MessageRef; image?: string; error: string };

const sidesOf = async (file: File) => {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch { return {}; }
};

/** Files of private messages. The inbox worker encrypts, moves and keeps them. */
export function useInboxFiles(tell: (command: object) => void) {
  /** By the key of the message. */
  const opened = reactive(new Map<string, OpenedFile>());
  const uploads = reactive(new Map<string, PendingUpload>());
  const state = reactive({ opened, uploads, usedSpace: 0 });

  watch(keptFilesLimit, limit => tell({ type: 'fileLimit', bytes: limit * 1024 * 1024 }));

  const open = (key: string) => {
    const file = opened.get(key);
    if (file && !file.error) return;
    opened.set(key, { loaded: 0, total: 0 });
    tell({ type: 'openFile', key });
  };
  const release = (key: string) => {
    const url = opened.get(key)?.url;
    if (url) URL.revokeObjectURL(url);
    opened.delete(key);
  };

  /** Keeps the order of files, because some need a preview first. */
  let last: Promise<unknown> = Promise.resolve();
  const start = async (upload: PendingUpload) => {
    Object.assign(upload, { error: '', loaded: 0, total: 0 });
    const { token, thread, file, text, reply } = upload;
    const before = last;
    const previews = Promise.all([
      /^image\/(png|jpeg|webp)$/.test(file.type) ? prepareInboxImage(file).catch(() => undefined) : undefined,
      /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) ? sidesOf(file) : {}
    ]);
    last = previews;
    await before;
    const [image, sides] = await previews;
    if (!uploads.has(token)) return;
    upload.image = image;
    tell({ type: 'upload', token, members: thread.split(':'), file, text, reply: reply && { ...reply }, image, ...sides });
  };
  const upload = (thread: string, file: File, text: string, reply?: MessageRef) => {
    const token = crypto.randomUUID();
    uploads.set(token, { token, thread, file, text, reply, error: '', loaded: 0, total: 0 });
    void start(uploads.get(token)!);
  };
  const retry = (token: string) => { const pending = uploads.get(token); if (pending?.error) void start(pending); };
  const cancel = (token: string) => {
    if (!uploads.get(token)?.error) tell({ type: 'cancelUpload', token });
    uploads.delete(token);
  };

  const receive = (type: string, value: any) => {
    if (type === 'space') state.usedSpace = value;
    else if (type === 'transfer') {
      const target = uploads.get(value.key) ?? opened.get(value.key);
      if (target) Object.assign(target, { loaded: value.loaded, total: value.total });
    } else if (type === 'uploaded') {
      const pending = uploads.get(value.token);
      if (value.error && pending) pending.error = value.error;
      else uploads.delete(value.token);
    } else if (type === 'file') {
      const file = opened.get(value.key);
      // Nobody looks at it anymore.
      if (!file) return;
      if (value.error) file.error = value.error;
      else opened.set(value.key, { ...file, kind: value.kind, blob: value.blob, url: URL.createObjectURL(value.blob) });
    }
  };
  const reset = () => {
    for (const key of [...opened.keys()]) release(key);
    uploads.clear();
    state.usedSpace = 0;
  };

  return { state: Object.assign(state, { open, release, upload, retry, cancel }), receive, reset };
}
