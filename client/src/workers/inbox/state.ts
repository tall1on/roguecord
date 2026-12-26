import type { createMailbox, Bundle, Stock } from '../../utils/inboxCrypto';
import type { Mark } from '../../utils/inboxChanges';
import type { Changes, openRatchet } from '../../utils/inboxRatchet';
import { letterKey, type Contact, type Delivering, type Letter, type Person } from '../../utils/inboxTypes';

export type ServerFeatures = { files: { max: number; days: number } | null; calls: boolean };
type Answer = (answer: { type: string; payload: any } | null) => void;
export type Route = {
  url: string; socket: WebSocket; members: Map<string, string>;
  /** Known once this server let the user in. */
  serverId?: string;
  /** Missing on older servers. */
  features?: ServerFeatures;
  requests: Map<string, (bundle?: Bundle) => void>;
  devices: Map<string, Set<string>>; claims: Map<string, (stock?: Stock) => void>;
  /** Who waits for an answer, by the number of the request. */
  answers: Map<string, Answer>;
};
/** A change on its way to others. Older versions confirm it without doing anything. */
export type Action = Delivering & {
  id: string;
  content: Record<string, unknown> & { kind: string };
  /** A newer action with the same subject replaces this one. */
  subject: string;
  thread: string;
  /** The user's other devices get it too. */
  synced: boolean;
  created: number;
};

/** Filled when the inbox opens. */
export const inbox = {} as {
  mailbox: Awaited<ReturnType<typeof createMailbox>>;
  ratchet: Awaited<ReturnType<typeof openRatchet>>;
};
export const routes = new Map<string, Route>();
export const enrolled = new Set<string>();
export const leaving = new Set<string>();
export const history = new Map<string, Letter>();
export const receipts = new Map<string, Letter>();
export const actions = new Map<string, Action>();
export const marks = new Map<string, Mark>();
export const book = {
  /** The name we first learned for each person, and from where. Only that server may change it. */
  pins: {} as Record<string, { name: string; url: string }>,
  people: {} as Record<string, Person>
};

export const post = (type: string, value: unknown) => self.postMessage({ type, value });

let chain = Promise.resolve();
/** Everything that changes stored data runs one after the other. */
export function enqueue(job: () => Promise<unknown>) {
  chain = chain.then(job).then(() => {}, error => {
    console.error('Inbox operation failed', error);
    post('error', error?.name === 'InvalidStateError'
      ? 'Private messages are open in another tab. Close it and reload to use this inbox.'
      : 'Inbox operation failed. Check local storage and reconnect.');
  });
  return chain;
}

export function index(letter: Letter) {
  history.set(letterKey(letter), letter);
  if (letter.receipt) receipts.set(letter.receipt, letter);
}
export async function save(letter: Letter, changes: Changes = new Map()) {
  await inbox.ratchet.commit(changes, { name: letterKey(letter), value: letter });
  index(letter);
  post('letter', letter);
}

export const isBlocked = (person: string) => book.people[person]?.blocked === true;
/** Whether some server knows this device, so that it could tell us about the others. */
export const online = () => [...routes.values()].some(route => route.devices.get(inbox.mailbox.id)?.has(inbox.ratchet.device));

export function contacts() {
  const { pins } = book;
  const all = new Map<string, Contact>();
  let changed = false;
  for (const route of routes.values()) for (const [id, name] of route.members) {
    if (id === inbox.mailbox.id || pins[id]?.name === name || (pins[id] && pins[id].url !== route.url)) continue;
    pins[id] = { name, url: route.url };
    changed = true;
  }
  for (const route of routes.values()) for (const [id, name] of route.members) {
    if (id === inbox.mailbox.id) continue;
    if (!all.has(id)) all.set(id, { id, name: pins[id].name, others: [] });
    if (pins[id].name !== name) all.get(id)!.others.push({ name, server: new URL(route.url).host });
  }
  post('contacts', [...all.values()].sort((a, b) => a.name.localeCompare(b.name)));
  if (changed) enqueue(() => inbox.ratchet.commit(new Map([['names', book.pins]])));
  tellFeatures();
}

/** What the servers can relay, and for whom. */
export function tellFeatures() {
  post('relays', [...routes.values()].flatMap(({ url, serverId, features, members }) => serverId && features && members.size
    ? [{ server: serverId, host: new URL(url).host, members: [...members.keys()], maxFileSize: features.files?.max ?? 0,
        fileDays: features.files?.days ?? 0, calls: features.calls }]
    : []));
}

export function send(route: Route, type: string, payload = {}) {
  if (route.socket.readyState !== WebSocket.OPEN) throw new Error('Offline');
  route.socket.send(JSON.stringify({ type: `dm:${type}`, payload }));
}

let nextRequest = 1;
/** Sends something that the server answers. Fails when the server refuses it, does not answer, or is gone. */
export function ask(route: Route, type: string, payload: Record<string, unknown>, timeout = 20_000) {
  return new Promise<any>((resolve, reject) => {
    const request = String(nextRequest++);
    const timer = setTimeout(() => finish(null), timeout);
    const finish: Answer = answer => {
      clearTimeout(timer);
      route.answers.delete(request);
      if (!answer) reject(new Error('The connection to the server was lost.'));
      else if (answer.type === 'dm:refused') reject(new Error(typeof answer.payload.error === 'string' ? answer.payload.error : 'The server refused this.'));
      else resolve(answer.payload);
    };
    route.answers.set(request, finish);
    try { send(route, type, { ...payload, request }); } catch { finish(null); }
  });
}
