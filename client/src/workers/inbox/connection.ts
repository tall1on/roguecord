import { isId } from '../../utils/inboxTypes';
import { introduceDevices } from './actions';
import { refresh, resetRetryDelay, status } from './delivery';
import { receive } from './receive';
import { contacts, enqueue, enrolled, inbox, leaving, post, routes, send, tellFeatures, type Route } from './state';

// Waiting until the page has checked that the server is the one we know at this address.
const challenges = new Map<string, { nonce: string; serverId?: string }>();

export function connect(url: string) {
  if (routes.has(url) || !enrolled.has(url)) return;
  const socket = new WebSocket(url);
  const route: Route = { url, socket, members: new Map(), requests: new Map(), claims: new Map(), devices: new Map(), answers: new Map() };
  routes.set(url, route);
  socket.onopen = () => send(route, 'hello');
  socket.onclose = event => {
    routes.delete(url);
    for (const reject of route.requests.values()) reject();
    for (const reject of route.claims.values()) reject();
    for (const reject of [...route.answers.values()]) reject(null);
    contacts();
    if (event.code === 4004) {
      post('error', event.reason || 'A shared server needs an update for multiple inbox devices.');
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
    if (typeof message?.type === 'string') handleMessage(route, message.type, message.payload);
  };
}

function handleMessage(route: Route, type: string, p: any) {
  const { mailbox, ratchet } = inbox;
  const { url, socket } = route;
  if (typeof p?.request === 'string') return route.answers.get(p.request)?.({ type, payload: p });
  if (type === 'dm:challenge' && isId(p?.nonce)) enqueue(async () => {
    if (p.version !== 2) {
      post('error', 'A shared server needs an update for secure messages.');
      socket.close(4000);
      enrolled.delete(url);
      return;
    }
    challenges.set(url, p);
    post('challenge', { url, serverId: p.serverId });
  });
  if (type === 'dm:key') route.requests.get(p?.peer)?.(p.bundle);
  if (type === 'dm:claimed') route.claims.get(p?.peer)?.(p.stock);
  if (leaving.has(url)) {
    if (type === 'dm:directory') send(route, 'leave');
    return;
  }
  // What happens on this server while another one is open. Older servers do not answer.
  if (type === 'dm:directory') send(route, 'watch', { threads: true });
  if (type === 'dm:watch_state' || type === 'dm:watch_message' || type === 'dm:watch_event') post('watch', { url, type: type.slice('dm:watch_'.length), payload: p });
  if (type === 'dm:refill') enqueue(async () => {
    send(route, 'publish', await mailbox.publish(ratchet.device, await ratchet.prekeys()));
  });
  if (type === 'dm:features') {
    const { files, calls } = p ?? {};
    route.features = {
      files: Number.isFinite(files?.max) && files.max > 0 && Number.isFinite(files.days) ? { max: files.max, days: files.days } : null,
      calls: calls === true
    };
    tellFeatures();
  }
  if (type === 'dm:call_event' && route.serverId) post('callEvent', { ...p, server: route.serverId });
  if (type === 'dm:directory' || type === 'dm:member') {
    const list = type === 'dm:directory' ? p : [p];
    if (!Array.isArray(list)) return;
    if (type === 'dm:directory') resetRetryDelay();
    for (const member of list) if (isId(member?.id) && typeof member.name === 'string') {
      route.members.set(member.id, member.name);
      if (typeof member.device === 'string' && /^[a-zA-Z0-9+/]{43}$/.test(member.device)) {
        if (!route.devices.has(member.id)) route.devices.set(member.id, new Set());
        route.devices.get(member.id)!.add(member.device);
      }
    }
    if (route.devices.get(mailbox.id)?.has(ratchet.device)) {
      enqueue(() => refresh(route, undefined, type === 'dm:member' && p?.id !== mailbox.id ? p?.id : undefined));
      if (type === 'dm:directory' || p?.id === mailbox.id) enqueue(introduceDevices);
    }
    else contacts();
  }
  if (type === 'dm:removed' && isId(p?.id)) {
    route.members.delete(p.id);
    route.devices.delete(p.id);
    enqueue(() => refresh(route, p.id));
  }
  if (type === 'dm:packet' && p) enqueue(async () => {
    if (route.members.has(p.sender)) await receive(route, p.sender, p.id, p.body);
  });
  if (type === 'dm:status') enqueue(() => status(route, p));
}

export async function login({ url, serverId, trusted }: { url: string; serverId?: string; trusted: boolean }) {
  const route = routes.get(url);
  const challenge = challenges.get(url);
  challenges.delete(url);
  if (!route || !challenge || challenge.serverId !== serverId) return;
  if (!trusted) {
    post('error', `Private messages through ${new URL(url).host} are paused, because it uses the identity of another server you know. Open that server to check it, then restart the app.`);
    enrolled.delete(url);
    route.socket.close(4000);
    return;
  }
  const proof = await inbox.mailbox.login(challenge, url, inbox.ratchet.device);
  if (route.socket.readyState !== WebSocket.OPEN) return;
  route.serverId = serverId;
  send(route, 'login', proof);
}

export function leave(url: string) {
  leaving.add(url);
  const route = routes.get(url);
  if (!route) return;
  route.members.clear();
  contacts();
  if (route.socket.readyState === WebSocket.OPEN) send(route, 'leave');
}
