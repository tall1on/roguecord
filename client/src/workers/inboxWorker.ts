import { checkBundle, createMailbox, randomId, type Bundle } from '../utils/inboxCrypto';

export type Contact = { id: string; name: string };
type Delivery = { state: string; route?: string; expires?: number };
export type Letter = {
  id: string; sender: string; members: string[]; names: Record<string, string>; text: string;
  time: number; read: boolean; delivery: Record<string, Delivery>; receipt?: string;
};
type Route = {
  url: string; socket: WebSocket; members: Map<string, string>;
  requests: Map<string, (bundle?: Bundle) => void>;
};
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const routes = new Map<string, Route>();
const enrolled = new Set<string>();
const leaving = new Set<string>();
const keys = new Map<string, Bundle>();
const history = new Map<string, Letter>();
const receipts = new Map<string, Letter>();
let mailbox: Awaited<ReturnType<typeof createMailbox>>;
let db: IDBDatabase;
let chain = Promise.resolve();
const post = (type: string, value: unknown) => self.postMessage({ type, value });
function enqueue(job: () => Promise<void>) {
  chain = chain.then(job).catch(() => post('error', 'Inbox operation failed. Check local storage and reconnect.'));
}
function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function index(letter: Letter) {
  history.set(`${letter.sender}:${letter.id}`, letter);
  if (letter.receipt) receipts.set(letter.receipt, letter);
}
async function save(letter: Letter) {
  const name = `${letter.sender}:${letter.id}`;
  const value = await mailbox.store(name, letter);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('letters', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('letters').put({ name, value }, name);
  });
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
async function dispatch(letter: Letter, peer: string) {
  const receipt = letter.sender !== mailbox.id;
  const id = receipt ? letter.receipt! : letter.id;
  const content = receipt ? { kind: letter.read ? 'Read' : 'Delivered', ref: letter.id }
    : { kind: 'text', members: letter.members, text: letter.text };
  let error = 'No route to user';
  for (const route of routes.values()) {
    if (!route.members.has(peer)) continue;
    try {
      const body = await mailbox.seal(await getKey(route, peer), id, content);
      if (body.length > 32768) throw new Error('Too large');
      if (!receipt) {
        letter.delivery[peer] = { state: 'Pending', route: route.url };
        await save(letter);
      }
      send(route, 'send', { peer, id, body });
      return;
    } catch { error = 'Could not verify key or reach relay'; }
  }
  if (!receipt) {
    letter.delivery[peer] = { state: error };
    await save(letter);
  }
}
async function receive(route: Route, sender: string, id: string, body: string) {
  if (!valid(sender) || !valid(id) || sender === mailbox.id || typeof body !== 'string' || body.length > 32768) return;
  const key = await getKey(route, sender);
  const ack = () => {
    if (route.socket.readyState === WebSocket.OPEN) send(route, 'ack', { peer: sender, id });
  };
  let data;
  try { data = await mailbox.open(key, id, body); } catch { return ack(); }
  if (data?.kind === 'text') {
    const { members, text } = data;
    if (!Array.isArray(members) || members.length > 10 || !members.every(valid) || !members.includes(sender)
      || !members.includes(mailbox.id) || new Set(members).size !== members.length
      || typeof text !== 'string' || !text.trim() || text.length > 1500) return ack();
    const existing = history.get(`${sender}:${id}`);
    const letter = existing ?? makeLetter(sender, id, members, text);
    // ACK only after commit. A retry of a saved letter can replace a lost receipt.
    if (!letter.receipt) letter.receipt = randomId();
    await save(letter);
    ack();
    if (letter.receipt) await dispatch(letter, sender);
    return;
  }
  if (valid(data?.ref) && (data.kind === 'Read' || data.kind === 'Delivered')) {
    const letter = history.get(`${mailbox.id}:${data.ref}`);
    const status = letter?.delivery[sender];
    if (letter && status && status.state !== 'Read') {
      status.state = data.kind;
      await save(letter);
    }
  }
  ack();
}
function makeLetter(sender: string, id: string, members: string[], text: string): Letter {
  const names: Record<string, string> = {};
  for (const peer of members) for (const route of routes.values()) {
    const name = route.members.get(peer);
    if (name) names[peer] = name;
  }
  return { sender, id, members: members.sort(), names, text, time: Date.now(), read: sender === mailbox.id,
    receipt: sender === mailbox.id ? undefined : randomId(), delivery: {} };
}
async function status(route: Route, p: any) {
  if (!valid(p?.peer) || !valid(p.id)) return;
  const incoming = receipts.get(p.id);
  if (incoming && incoming.sender === p.peer && !p.error && Number.isFinite(p.expires)) {
    receipts.delete(p.id);
    delete incoming.receipt;
    return save(incoming);
  }
  const letter = history.get(`${mailbox.id}:${p.id}`);
  const delivery = letter?.delivery[p.peer];
  if (!letter || !delivery || delivery.route !== route.url || delivery.state !== 'Pending') return;
  if (p.error === 'No route to user') {
    route.members.delete(p.peer);
    contacts();
    return dispatch(letter, p.peer);
  }
  delivery.state = p.error || !Number.isFinite(p.expires) ? 'Inbox full' : 'Accepted';
  delivery.expires = p.expires;
  await save(letter);
}
async function refresh(route: Route, removed?: string) {
  contacts();
  for (const letter of history.values()) {
    for (const [peer, delivery] of Object.entries(letter.delivery)) {
      if (delivery.state === 'Pending' && !delivery.route && route.members.has(peer)) {
        await dispatch(letter, peer);
        continue;
      }
      if (delivery.route !== route.url || !['Pending', 'Accepted'].includes(delivery.state)) continue;
      if (delivery.expires && delivery.expires <= Date.now()) {
        delivery.state = 'Delivery unconfirmed';
        await save(letter);
        continue;
      }
      if (removed ? removed === peer : !route.members.has(peer) || delivery.state === 'Pending') await dispatch(letter, peer);
    }
  }
  if (!removed) for (const letter of receipts.values()) {
    if (route.members.has(letter.sender)) await dispatch(letter, letter.sender);
  }
}
function connect(url: string) {
  if (routes.has(url) || !enrolled.has(url)) return;
  const socket = new WebSocket(url);
  const route: Route = { url, socket, members: new Map(), requests: new Map() };
  routes.set(url, route);
  socket.onopen = () => send(route, 'hello');
  socket.onclose = event => {
    routes.delete(url);
    for (const reject of route.requests.values()) reject();
    contacts();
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
    if (type === 'dm:challenge' && valid(p?.nonce)) enqueue(async () => send(route, 'login', { id: mailbox.id, signature: await mailbox.login(p.nonce) }));
    if (type === 'dm:key') route.requests.get(p?.peer)?.(p.bundle);
    if (leaving.has(url)) {
      if (type === 'dm:directory') send(route, 'leave');
      return;
    }
    if (type === 'dm:directory' || type === 'dm:member') {
      const list = type === 'dm:directory' ? p : [p];
      if (!Array.isArray(list)) return;
      for (const member of list) if (valid(member?.id) && typeof member.name === 'string') route.members.set(member.id, member.name);
      if (type === 'dm:directory') enqueue(() => refresh(route)); else contacts();
    }
    if (type === 'dm:removed' && valid(p?.id)) {
      route.members.delete(p.id);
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
      const open = indexedDB.open(`roguecord.inbox.${mailbox.id}`, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('letters');
      db = await request(open);
      const saved = await request(db.transaction('letters').objectStore('letters').getAll());
      for (const row of saved) index(await mailbox.load(row.name, row.value));
      post('history', [...history.values()].sort((a, b) => a.time - b.time));
      for (const url of data.leaving) leaving.add(url);
      for (const url of data.urls) { enrolled.add(url); connect(url); }
      break;
    }
    case 'register': post('register', mailbox.registration); break;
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
      const { members, text } = data;
      if (members.length > 10 || !members.includes(mailbox.id) || !members.every(valid) || !text.trim() || text.length > 1500) return;
      const letter = makeLetter(mailbox.id, randomId(), members, text);
      for (const peer of members) if (peer !== mailbox.id) letter.delivery[peer] = { state: 'Pending' };
      await save(letter);
      for (const peer of Object.keys(letter.delivery)) await dispatch(letter, peer);
      break;
    }
    case 'retry': {
      const letter = history.get(`${mailbox.id}:${data.id}`);
      if (letter?.delivery[data.peer]) await dispatch(letter, data.peer);
      break;
    }
    case 'read': {
      const letter = history.get(data.key);
      if (!letter || letter.read) return;
      letter.read = true;
      if (letter.receipt) receipts.delete(letter.receipt);
      letter.receipt = randomId();
      await save(letter);
      await dispatch(letter, letter.sender);
      break;
    }
  }
});

setInterval(() => enqueue(async () => {
  for (const letter of history.values()) for (const delivery of Object.values(letter.delivery)) {
    if (delivery.state === 'Accepted' && delivery.expires && delivery.expires <= Date.now()) {
      delivery.state = 'Delivery unconfirmed';
      await save(letter);
    }
  }
}), 60000);
