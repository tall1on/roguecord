import { checkBundle, verifyPrekey, type Bundle, type Stock } from '../../utils/inboxCrypto';
import { packText } from '../../utils/inboxContent';
import type { Changes, Envelope } from '../../utils/inboxRatchet';
import type { Copy, Delivering, Letter } from '../../utils/inboxTypes';
import { actions, contacts, history, inbox, online, receipts, routes, save, send, enqueue, type Action, type Route } from './state';

/** Something for the devices of several people: a message, a receipt for one, or a change. */
type Parcel = {
  /** Of its packets. */
  id: string;
  record: Delivering;
  content: () => unknown;
  save: (changes?: Changes) => Promise<void>;
  /** Nobody confirms these, so they are done when the relay has them. */
  brief: boolean;
  /** Called when all devices of a person have their copy at the relay. */
  accepted?: () => void;
};

const keys = new Map<string, Bundle>();
export const outbox = (peer: string, id: string) => `out:${peer}:${id}`;
const failed = (state: string) => !['Pending', 'Accepted', 'Delivered', 'Read'].includes(state);

/** The message itself if the user wrote it, otherwise the receipt for it. */
export function letterParcel(letter: Letter): Parcel {
  const own = letter.sender === inbox.mailbox.id;
  return {
    id: own ? letter.id : letter.receipt!, record: letter, brief: !own,
    content: () => own ? packText(letter, letter.members, letter.time)
      // Nobody saw a message that was deleted before.
      : { kind: letter.read && !letter.deleted ? 'Read' : 'Delivered', ref: letter.id },
    save: changes => save(letter, changes),
    accepted: own ? undefined : () => {
      receipts.delete(letter.receipt!);
      delete letter.receipt;
    }
  };
}
const isDone = (action: Action) => !action.unsynced && !Object.keys(action.copies ?? {}).length
  && Object.values(action.delivery).every(({ state }) => state === 'Accepted');
export function actionParcel(action: Action): Parcel {
  return {
    id: action.id, record: action, brief: true, content: () => action.content,
    save: async (changes = new Map()) => {
      const done = isDone(action);
      if (done) actions.delete(action.id); else actions.set(action.id, action);
      await inbox.ratchet.commit(changes.set(`act:${action.id}`, done ? undefined : action));
    }
  };
}
function* parcels() {
  for (const letter of history.values()) if (letter.sender === inbox.mailbox.id || letter.receipt) yield letterParcel(letter);
  for (const action of actions.values()) yield actionParcel(action);
}
/** Stops sending something. What a relay already has still arrives. */
export function withdraw(record: Delivering, id: string, changes: Changes) {
  for (const [peer, copies] of Object.entries(record.copies ?? {})) {
    changes.set(outbox(peer, id), undefined);
    for (const copy of copies) changes.set(`${outbox(peer, id)}:${copy.device}`, undefined);
  }
  delete record.copies;
  delete record.unsynced;
}

const firstRetry = 30_000;
let retryDelay = firstRetry;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
export const resetRetryDelay = () => { retryDelay = firstRetry; };
/** A full inbox empties when its owner comes online, which nobody tells us. */
function retryLater() {
  retryTimer ??= setTimeout(() => {
    retryTimer = undefined;
    retryDelay = Math.min(retryDelay * 2, 15 * 60_000);
    enqueue(async () => {
      for (const parcel of parcels()) for (const [peer, copies] of Object.entries(parcel.record.copies ?? {})) {
        for (const copy of copies) {
          if (failed(copy.state) && [...routes.values()].some(r => r.devices.get(peer)?.has(copy.device))) await dispatch(parcel, peer, copy);
        }
      }
    });
  }, retryDelay);
}

export async function getKey(route: Route, peer: string) {
  const known = keys.get(peer);
  if (known) return known;
  const bundle = await new Promise<Bundle>((resolve, reject) => {
    const timer = setTimeout(() => { route.requests.delete(peer); reject(); }, 8000);
    route.requests.set(peer, value => {
      clearTimeout(timer);
      route.requests.delete(peer);
      if (value) resolve(value); else reject();
    });
    send(route, 'key', { peer });
  });
  keys.set(peer, await checkBundle(peer, bundle));
  return bundle;
}
const noPrekey = new Error('No prekeys available');
function claim(route: Route, peer: string, device: string) {
  return new Promise<Stock>((resolve, reject) => {
    const timer = setTimeout(() => { route.claims.delete(peer); reject(); }, 8000);
    route.claims.set(peer, stock => {
      clearTimeout(timer);
      route.claims.delete(peer);
      if (stock) resolve(stock); else reject(noPrekey);
    });
    send(route, 'claim', { peer, device });
  });
}
function summarize(record: Delivering, peer: string) {
  const delivery = record.delivery[peer];
  const copies = record.copies?.[peer];
  if (!delivery || !copies?.length || ['Delivered', 'Read'].includes(delivery.state)) return;
  delivery.state = copies.some(c => c.state === 'Accepted') ? 'Accepted'
    : copies.some(c => c.state === 'Pending') ? 'Pending' : copies[0].state;
}

/** Sends a parcel to all devices of somebody, or one copy again. */
export async function dispatch(parcel: Parcel, peer: string, retry?: Copy) {
  const { id, record } = parcel;
  const { mailbox, ratchet } = inbox;
  const targets = new Map<string, Route[]>();
  for (const route of routes.values()) {
    if (!route.members.has(peer) || !route.devices.get(mailbox.id)?.has(ratchet.device)) continue;
    for (const device of route.devices.get(peer) ?? []) {
      if (peer === mailbox.id && device === ratchet.device) continue;
      if (!targets.has(device)) targets.set(device, []);
      targets.get(device)!.push(route);
    }
  }
  const copies = (record.copies ??= {})[peer] ??= [];
  if (!retry) for (const device of targets.keys()) {
    if (!copies.some(c => c.device === device)) copies.push({ device, state: 'Pending' });
  }
  const unsynced = peer === mailbox.id && !retry && !online();
  if (!copies.length) {
    delete record.copies[peer];
    if (record.delivery[peer]) {
      record.delivery[peer] = { state: [...routes.values()].some(r => r.members.has(peer))
        ? 'Waiting for a secure device' : online() ? 'No route to user' : 'Pending' };
      await parcel.save();
    } else if (peer === mailbox.id && unsynced !== !!record.unsynced) {
      record.unsynced = unsynced;
      await parcel.save();
    }
    return;
  }
  if (peer === mailbox.id && !retry) record.unsynced = unsynced;
  const legacy = outbox(peer, id);
  const previous = await ratchet.load<Envelope>(legacy);
  for (const copy of retry ? [retry] : copies) {
    if (!retry && copy.state === 'Accepted') continue;
    const { device } = copy;
    const name = `${legacy}:${device}`;
    let envelope = await ratchet.load<Envelope>(name);
    let changes: Changes = new Map();
    if (!envelope && previous?.device === device) {
      envelope = previous;
      changes.set(name, envelope).set(legacy, undefined);
    }
    copy.state = 'No route to user';
    for (const route of targets.get(device) ?? []) {
      copy.route = route.url;
      if (!envelope) {
        try {
          const key = await getKey(route, peer);
          const pending = await ratchet.outgoing(peer, device, id, parcel.content(),
            async () => verifyPrekey(key, device, await claim(route, peer, device)));
          const body = await mailbox.seal(key, id, pending.frame);
          if (body.length > 49152) throw new Error('Too large');
          envelope = { device, body };
          changes = pending.changes.set(name, envelope);
        } catch (error) {
          copy.state = error === noPrekey ? 'Waiting for a secure device' : 'Secure session unavailable';
          continue;
        }
      }
      copy.state = 'Pending';
      summarize(record, peer);
      await parcel.save(changes);
      try {
        send(route, 'send', { peer, id, ...envelope });
        break;
      } catch { copy.state = 'Could not reach relay'; }
    }
    if (copy.state !== 'Pending') {
      summarize(record, peer);
      await parcel.save();
      if (targets.has(device)) retryLater();
    }
  }
}

function findParcel(id: string) {
  const letter = receipts.get(id) ?? history.get(`${inbox.mailbox.id}:${id}`);
  if (letter) return letterParcel(letter);
  const action = actions.get(id);
  return action && actionParcel(action);
}

export async function status(route: Route, p: any) {
  if (typeof p?.peer !== 'string' || typeof p.id !== 'string') return;
  const { peer } = p;
  const parcel = findParcel(p.id);
  const copies = parcel?.record.copies?.[peer];
  // Older single-device relays did not echo the target device in status events.
  const copy = copies?.find(c => c.device === p.device || (!p.device && c.route === route.url));
  if (!parcel || !copies || !copy || copy.route !== route.url || copy.state !== 'Pending') return;
  if (p.error === 'No route to user') {
    // Perhaps only this device is gone.
    const devices = route.devices.get(peer);
    devices?.delete(copy.device);
    if (!devices?.size) {
      route.members.delete(peer);
      route.devices.delete(peer);
      contacts();
    }
    return dispatch(parcel, peer, copy);
  }
  const accepted = p.accepted === true || (!p.error && Number.isFinite(p.expires));
  copy.state = accepted ? 'Accepted' : 'Inbox full';
  if (!accepted) retryLater();
  const { record } = parcel;
  summarize(record, peer);
  const changes: Changes = new Map();
  const delivered = ['Delivered', 'Read'].includes(record.delivery[peer]?.state);
  if (accepted && (parcel.brief || delivered || peer === inbox.mailbox.id)) {
    changes.set(`${outbox(peer, p.id)}:${copy.device}`, undefined);
    if (copies.every(c => c.state === 'Accepted')) {
      delete record.copies![peer];
      parcel.accepted?.();
    }
  }
  await parcel.save(changes);
}

/** Goes on with everything that waits, after a server said who is there or who left. */
export async function refresh(route: Route, removed?: string, published?: string) {
  contacts();
  for (const parcel of parcels()) {
    const { record } = parcel;
    for (const [peer, copies] of Object.entries(record.copies ?? {})) {
      for (const copy of copies) {
        if ((failed(copy.state) || (copy.state === 'Pending' && !copy.route))
          && route.devices.get(peer)?.has(copy.device)
          && (!published || published === peer)) {
          await dispatch(parcel, peer, copy);
          continue;
        }
        if (published) continue;
        if (copy.route !== route.url || !['Pending', 'Accepted'].includes(copy.state)) continue;
        if (removed ? removed === peer : !route.members.has(peer) || copy.state === 'Pending') {
          if (copy.state === 'Accepted' && ['Delivered', 'Read'].includes(record.delivery[peer]?.state)) continue;
          await dispatch(parcel, peer, copy);
        }
      }
    }
    for (const [peer, delivery] of Object.entries(record.delivery)) {
      if (!record.copies?.[peer]?.length && ['Pending', 'Waiting for a secure device'].includes(delivery.state)
        && route.devices.has(peer)) await dispatch(parcel, peer);
    }
    if (record.unsynced && !removed && !published && online()) await dispatch(parcel, inbox.mailbox.id);
  }
  if (!removed) for (const letter of [...receipts.values()]) {
    if (route.members.has(letter.sender) && !letter.copies?.[letter.sender]?.length) await dispatch(letterParcel(letter), letter.sender);
  }
}
