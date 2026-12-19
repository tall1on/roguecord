import { checkBundle, createMailbox, randomId, verifyPrekey, type Bundle, type Stock } from '../utils/inboxCrypto';
import { openRatchet, type Changes, type Envelope } from '../utils/inboxRatchet';

export type Contact = { id: string; name: string };
type Delivery = { state: string };
type Copy = Delivery & { device: string; route?: string };
import { validContent } from '../utils/inboxContent';

export type Letter = {
  image?: string;
  id: string; sender: string; members: string[]; names: Record<string, string>; text: string;
  time: number; read: boolean; delivery: Record<string, Delivery>; receipt?: string;
  copies?: Record<string, Copy[]>;
};
type Route = {
  url: string; socket: WebSocket; members: Map<string, string>;
  requests: Map<string, (bundle?: Bundle) => void>;
  devices: Map<string, Set<string>>; claims: Map<string, (stock?: Stock) => void>;
};
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const routes = new Map<string, Route>();
const enrolled = new Set<string>();
const leaving = new Set<string>();
const keys = new Map<string, Bundle>();
const history = new Map<string, Letter>();
const receipts = new Map<string, Letter>();
let mailbox: Awaited<ReturnType<typeof createMailbox>>;
let ratchet: Awaited<ReturnType<typeof openRatchet>>;
const outbox = (peer: string, id: string) => `out:${peer}:${id}`;
let chain = Promise.resolve();
const post = (type: string, value: unknown) => self.postMessage({ type, value });
function enqueue(job: () => Promise<void>) {
  chain = chain.then(job).catch(error => post('error', error?.name === 'InvalidStateError'
    ? 'Private messages are open in another tab. Close it and reload to use this inbox.'
    : 'Inbox operation failed. Check local storage and reconnect.'));
}
function index(letter: Letter) {
  history.set(`${letter.sender}:${letter.id}`, letter);
  if (letter.receipt) receipts.set(letter.receipt, letter);
}
async function save(letter: Letter, changes: Changes = new Map()) {
  const name = `${letter.sender}:${letter.id}`;
  await ratchet.commit(changes, { name, value: letter });
  index(letter);
  post('letter', letter);
}
function contacts() {
  const all = new Map<string, string>();
  for (const route of routes.values()) for (const [id, name] of route.members) {
    if (id !== mailbox.id) all.set(id, name);
  }
  post('contacts', Array.from(all, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
}
function send(route: Route, type: string, payload = {}) {
  if (route.socket.readyState !== WebSocket.OPEN) throw new Error('Offline');
  route.socket.send(JSON.stringify({ type: `dm:${type}`, payload }));
}
async function getKey(route: Route, peer: string) {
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
function summarize(letter: Letter, peer: string) {
  const delivery = letter.delivery[peer];
  const copies = letter.copies?.[peer];
  if (!delivery || !copies?.length || ['Delivered', 'Read'].includes(delivery.state)) return;
  delivery.state = copies.some(c => c.state === 'Accepted') ? 'Accepted'
    : copies.some(c => c.state === 'Pending') ? 'Pending' : copies[0].state;
}
async function dispatch(letter: Letter, peer: string, retry?: Copy) {
  const receipt = letter.sender !== mailbox.id;
  const id = receipt ? letter.receipt! : letter.id;
  const content = receipt ? { kind: letter.read ? 'Read' : 'Delivered', ref: letter.id }
    : { kind: 'text', members: letter.members, text: letter.text, image: letter.image };
  const targets = new Map<string, Route[]>();
  for (const route of routes.values()) {
    if (!route.members.has(peer) || !route.devices.get(mailbox.id)?.has(ratchet.device)) continue;
    for (const device of route.devices.get(peer) ?? []) {
      if (peer === mailbox.id && device === ratchet.device) continue;
      if (!targets.has(device)) targets.set(device, []);
      targets.get(device)!.push(route);
    }
  }
  const copies = (letter.copies ??= {})[peer] ??= [];
  if (!retry) for (const device of targets.keys()) {
    if (!copies.some(c => c.device === device)) copies.push({ device, state: 'Pending' });
  }
  if (!copies.length) {
    if (letter.delivery[peer]) {
      letter.delivery[peer] = { state: [...routes.values()].some(r => r.members.has(peer))
        ? 'Waiting for a secure device' : 'No route to user' };
      await save(letter);
    }
    return;
  }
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
          const pending = await ratchet.outgoing(peer, device, id, content,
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
      summarize(letter, peer);
      await save(letter, changes);
      try {
        send(route, 'send', { peer, id, ...envelope });
        break;
      } catch { copy.state = 'Could not reach relay'; }
    }
    if (copy.state !== 'Pending') {
      summarize(letter, peer);
      await save(letter);
    }
  }
}
async function receive(route: Route, sender: string, id: string, body: string) {
  if (!valid(sender) || !valid(id) || typeof body !== 'string' || body.length > 49152) return;
  const key = await getKey(route, sender);
  const ack = () => {
    if (route.socket.readyState === WebSocket.OPEN) send(route, 'ack', { peer: sender, id });
  };
  const seen = `seen:${sender}:${id}`;
  if (await ratchet.load(seen)) return ack();
  let result;
  try {
    result = await ratchet.incoming(sender, id, await mailbox.open(key, id, body));
  } catch {
    post('error', 'A private message could not be verified on this device. No delivery receipt was sent.');
    return;
  }
  const { content: data, changes } = result;
  changes.set(seen, true);
  if (data?.kind === 'text') {
    const { members, text, image } = data;
    if (!Array.isArray(members) || members.length > 10 || !members.every(valid) || !members.includes(sender)
      || !members.includes(mailbox.id) || new Set(members).size !== members.length
      || !validContent(text, image)) return ack();
    const existing = history.get(`${sender}:${id}`);
    const letter = existing ?? makeLetter(sender, id, members, text, image);
    // A sent copy from another local device is already read and needs no receipt.
    if (sender === mailbox.id) {
      await save(letter, changes);
      return ack();
    }
    // ACK only after commit. A retry of a saved letter can replace a lost receipt.
    if (!letter.receipt) letter.receipt = randomId();
    await save(letter, changes);
    ack();
    if (letter.receipt) await dispatch(letter, sender);
    return;
  }
  if (valid(data?.ref) && (data.kind === 'Read' || data.kind === 'Delivered')) {
    const letter = history.get(`${mailbox.id}:${data.ref}`);
    if (letter && sender !== mailbox.id && letter.members.includes(sender) && letter.delivery[sender]?.state !== 'Read') {
      letter.delivery[sender] = { state: data.kind };
      changes.set(outbox(sender, data.ref), undefined);
      const copies = letter.copies?.[sender];
      for (const copy of copies ?? []) {
        if (copy.state === 'Accepted') changes.set(`${outbox(sender, data.ref)}:${copy.device}`, undefined);
      }
      if (copies?.every(c => c.state === 'Accepted')) delete letter.copies![sender];
      await save(letter, changes);
      return ack();
    }
  }
  await ratchet.commit(changes);
  ack();
}
function makeLetter(sender: string, id: string, members: string[], text: string, image?: string): Letter {
  const names: Record<string, string> = {};
  for (const peer of members) for (const route of routes.values()) {
    const name = route.members.get(peer);
    if (name) names[peer] = name;
  }
  return { sender, id, members: members.sort(), names, text, image, time: Date.now(), read: sender === mailbox.id,
    receipt: sender === mailbox.id ? undefined : randomId(), delivery: {} };
}
async function status(route: Route, p: any) {
  if (!valid(p?.peer) || !valid(p.id)) return;
  const incoming = receipts.get(p.id);
  const letter = incoming ?? history.get(`${mailbox.id}:${p.id}`);
  const copies = letter?.copies?.[p.peer];
  // Older single-device relays did not echo the target device in status events.
  const copy = copies?.find(c => c.device === p.device || (!p.device && c.route === route.url));
  if (!letter || !copies || !copy || copy.route !== route.url || copy.state !== 'Pending') return;
  if (p.error === 'No route to user') {
    route.members.delete(p.peer);
    route.devices.delete(p.peer);
    contacts();
    return dispatch(letter, p.peer, copy);
  }
  const accepted = p.accepted === true || (!p.error && Number.isFinite(p.expires));
  copy.state = accepted ? 'Accepted' : 'Inbox full';
  summarize(letter, p.peer);
  const changes: Changes = new Map();
  const delivered = ['Delivered', 'Read'].includes(letter.delivery[p.peer]?.state);
  if (accepted && (incoming || delivered || p.peer === mailbox.id)) {
    changes.set(`${outbox(p.peer, p.id)}:${copy.device}`, undefined);
    if (copies.every(c => c.state === 'Accepted')) {
      delete letter.copies![p.peer];
      if (incoming) {
        receipts.delete(p.id);
        delete incoming.receipt;
      }
    }
  }
  await save(letter, changes);
}
async function refresh(route: Route, removed?: string, published?: string) {
  contacts();
  for (const letter of history.values()) {
    for (const [peer, copies] of Object.entries(letter.copies ?? {})) {
      for (const copy of copies) {
        if ((copy.state === 'Waiting for a secure device' || (copy.state === 'Pending' && !copy.route))
          && route.devices.get(peer)?.has(copy.device)
          && (!published || published === peer)) {
          await dispatch(letter, peer, copy);
          continue;
        }
        if (published) continue;
        if (copy.route !== route.url || !['Pending', 'Accepted'].includes(copy.state)) continue;
        if (removed ? removed === peer : !route.members.has(peer) || copy.state === 'Pending') {
          if (copy.state === 'Accepted' && ['Delivered', 'Read'].includes(letter.delivery[peer]?.state)) continue;
          await dispatch(letter, peer, copy);
        }
      }
    }
    for (const [peer, delivery] of Object.entries(letter.delivery)) {
      if (!letter.copies?.[peer]?.length && ['Pending', 'Waiting for a secure device'].includes(delivery.state)
        && route.devices.has(peer)) await dispatch(letter, peer);
    }
  }
  if (!removed) for (const letter of receipts.values()) {
    if (route.members.has(letter.sender) && !letter.copies?.[letter.sender]?.length) await dispatch(letter, letter.sender);
  }
}
function connect(url: string) {
  if (routes.has(url) || !enrolled.has(url)) return;
  const socket = new WebSocket(url);
  const route: Route = { url, socket, members: new Map(), requests: new Map(), claims: new Map(), devices: new Map() };
  routes.set(url, route);
  socket.onopen = () => send(route, 'hello');
  socket.onclose = event => {
    routes.delete(url);
    for (const reject of route.requests.values()) reject();
    for (const reject of route.claims.values()) reject();
    contacts();
    if (event.code === 4004) {
      post('error', 'A shared server needs an update for multiple inbox devices.');
      return;
    }
    if (event.code === 4003) {
      enrolled.delete(url);
      leaving.delete(url);
      post('revoked', url);
      route.members.clear();
      enqueue(() => refresh(route));
    } else setTimeout(() => connect(url), 5000 + Math.random() * 2000);
  };
  socket.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    const { type, payload: p } = message;
    if (type === 'dm:challenge' && valid(p?.nonce)) enqueue(async () => {
      if (p.version !== 2) {
        post('error', 'A shared server needs an update for secure messages.');
        socket.close(4000);
        enrolled.delete(url);
        return;
      }
      send(route, 'login', { id: mailbox.id, device: ratchet.device, signature: await mailbox.login(p.nonce, ratchet.device) });
    });
    if (type === 'dm:key') route.requests.get(p?.peer)?.(p.bundle);
    if (type === 'dm:claimed') route.claims.get(p?.peer)?.(p.stock);
    if (leaving.has(url)) {
      if (type === 'dm:directory') send(route, 'leave');
      return;
    }
    if (type === 'dm:refill') enqueue(async () => {
      send(route, 'publish', await mailbox.publish(ratchet.device, await ratchet.prekeys()));
    });
    if (type === 'dm:directory' || type === 'dm:member') {
      const list = type === 'dm:directory' ? p : [p];
      if (!Array.isArray(list)) return;
      for (const member of list) if (valid(member?.id) && typeof member.name === 'string') {
        route.members.set(member.id, member.name);
        if (typeof member.device === 'string' && /^[a-zA-Z0-9+/]{43}$/.test(member.device)) {
          if (!route.devices.has(member.id)) route.devices.set(member.id, new Set());
          route.devices.get(member.id)!.add(member.device);
        }
      }
      if (route.devices.get(mailbox.id)?.has(ratchet.device)) {
        enqueue(() => refresh(route, undefined, type === 'dm:member' && p?.id !== mailbox.id ? p?.id : undefined));
      }
      else contacts();
    }
    if (type === 'dm:removed' && valid(p?.id)) {
      route.members.delete(p.id);
      route.devices.delete(p.id);
      enqueue(() => refresh(route, p.id));
    }
    if (type === 'dm:packet' && p) enqueue(async () => {
      if (route.members.has(p.sender)) await receive(route, p.sender, p.id, p.body);
    });
    if (type === 'dm:status') enqueue(() => status(route, p));
  };
}

self.onmessage = ({ data }) => enqueue(async () => {
  switch (data.type) {
    case 'init': {
      mailbox = await createMailbox(data.key);
      await new Promise<void>((resolve, reject) => {
        void navigator.locks.request(`roguecord.inbox.${mailbox.id}`, { ifAvailable: true }, lock => {
          if (!lock) return reject(new DOMException('Inbox already open', 'InvalidStateError'));
          resolve();
          return new Promise<void>(() => {});
        }).catch(reject);
      });
      ratchet = await openRatchet(mailbox.id);
      for (const letter of await ratchet.history(mailbox.load)) index(letter);
      post('history', [...history.values()].sort((a, b) => a.time - b.time));
      for (const url of data.leaving) leaving.add(url);
      for (const url of data.urls) { enrolled.add(url); connect(url); }
      break;
    }
    case 'register': if (ratchet) post('register', mailbox.registration); break;
    case 'join': leaving.delete(data.url); enrolled.add(data.url); connect(data.url); break;
    case 'leave': {
      leaving.add(data.url);
      const route = routes.get(data.url);
      if (route) {
        route.members.clear();
        contacts();
        if (route.socket.readyState === WebSocket.OPEN) send(route, 'leave');
      }
      break;
    }
    case 'send': {
      const { members, text, image } = data;
      if (members.length > 10 || !members.includes(mailbox.id) || !members.every(valid) || !validContent(text, image)) return;
      const letter = makeLetter(mailbox.id, randomId(), members, text, image);
      for (const peer of members) if (peer !== mailbox.id) letter.delivery[peer] = { state: 'Pending' };
      await save(letter);
      for (const peer of Object.keys(letter.delivery)) await dispatch(letter, peer);
      await dispatch(letter, mailbox.id);
      break;
    }
    case 'retry': {
      const letter = history.get(`${mailbox.id}:${data.id}`);
      const delivery = letter?.delivery[data.peer];
      if (letter && delivery && !['Delivered', 'Read'].includes(delivery.state)) await dispatch(letter, data.peer);
      break;
    }
    case 'deleteThread': {
      const names: string[] = [];
      const changes: Changes = new Map();
      for (const [name, letter] of history) {
        if (letter.members.join(':') !== data.key) continue;
        names.push(name);
        const outgoing = letter.sender === mailbox.id;
        const id = outgoing ? letter.id : letter.receipt;
        if (!id) continue;
        const peers = outgoing ? letter.members : [letter.sender];
        for (const peer of peers) {
          const base = outbox(peer, id);
          changes.set(base, undefined);
          for (const copy of letter.copies?.[peer] ?? []) changes.set(`${base}:${copy.device}`, undefined);
        }
      }
      // Keep sessions and seen markers so retries cannot recreate deleted history.
      await ratchet.commit(changes, undefined, { deleteLetters: names });
      for (const name of names) {
        const receipt = history.get(name)?.receipt;
        if (receipt) receipts.delete(receipt);
        history.delete(name);
      }
      post('threadDeleted', data.key);
      break;
    }
    case 'read': {
      const letter = history.get(data.key);
      if (!letter || letter.read) return;
      letter.read = true;
      const changes: Changes = new Map();
      if (letter.receipt) {
        changes.set(outbox(letter.sender, letter.receipt), undefined);
        for (const copy of letter.copies?.[letter.sender] ?? []) {
          changes.set(`${outbox(letter.sender, letter.receipt)}:${copy.device}`, undefined);
        }
        if (letter.copies) delete letter.copies[letter.sender];
        receipts.delete(letter.receipt);
      }
      letter.receipt = randomId();
      await save(letter, changes);
      await dispatch(letter, letter.sender);
      break;
    }
  }
});
