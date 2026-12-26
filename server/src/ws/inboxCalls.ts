import { randomBytes } from 'node:crypto';
import type { types } from 'mediasoup';
import { createAttemptLimit } from '../attemptLimit';
import { createWebRtcTransport, getWorker } from '../mediasoup';
import { getInboxSettings } from '../models';
import { getClientIceConfig } from '../turn';
import type { ClientConnection } from './connectionManager';

// Calls between two members, with this server in the middle because most people cannot reach each other directly. The media is
// encrypted before it gets here, and the server passes on what it cannot understand. It knows the two accounts and when they
// talk, tells nobody about it, and writes nothing down.

type Source = 'microphone' | 'camera' | 'screen' | 'sound';
const KINDS: Record<Source, types.MediaKind> = { microphone: 'audio', sound: 'audio', camera: 'video', screen: 'video' };
type Direction = 'send' | 'receive';
type Seat = {
  owner: string;
  /** Set once one of the person's devices took the call. */
  device?: string;
  client: ClientConnection | null;
  awayTimer?: NodeJS.Timeout;
  capabilities?: types.RtpCapabilities;
  transports: Partial<Record<Direction, types.WebRtcTransport>>;
  producers: Map<Source, types.Producer>;
  consumers: Map<string, types.Consumer>;
};
type Call = { id: string; caller: Seat; callee: Seat; router?: Promise<types.Router>; timer?: NodeJS.Timeout; closed: boolean };

export type InboxDevice = { client: ClientConnection; owner: string; device: string | undefined; sessionsOf: (owner: string) => ClientConnection[] };

// Each side needs two of the 100 ports that all voice channels share.
const MAX_CALLS = 8;
/** The app that calls gives up earlier. */
const RING_MS = 75_000;
/** How long a device can be without a connection before the call ends. */
const AWAY_MS = 30_000;
const callsStarted = createAttemptLimit({ max: 12, windowMs: 10 * 60_000 });
const calls = new Map<string, Call>();

// Frames of these can be encrypted without breaking what the server needs to see, which is where a picture starts.
const CODECS = [
  { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000, parameters: { 'x-google-start-bitrate': 1000 } }
] as types.RouterRtpCodecCapability[];
/** Others would tell the server how loud somebody speaks, for example. */
const EXTENSIONS = ['urn:ietf:params:rtp-hdrext:sdes:mid', 'http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time',
  'http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01'];
const withoutExtras = (capabilities: types.RtpCapabilities): types.RtpCapabilities =>
  ({ ...capabilities, headerExtensions: capabilities.headerExtensions?.filter(({ uri }) => EXTENSIONS.includes(uri)) });

const createSeat = (owner: string, client: ClientConnection | null = null, device?: string): Seat =>
  ({ owner, client, device, transports: {}, producers: new Map(), consumers: new Map() });
const tell = (client: ClientConnection | null, call: Call, event: string, payload: object = {}) => {
  if (client?.ws.readyState === 1) client.ws.send(JSON.stringify({ type: 'dm:call_event', payload: { room: call.id, event, ...payload } }));
};
const seats = (call: Call) => [call.caller, call.callee];

function clearSeat(seat: Seat) {
  for (const transport of Object.values(seat.transports)) transport.close();
  seat.transports = {};
  seat.producers.clear();
  seat.consumers.clear();
  seat.capabilities = undefined;
}

function close(call: Call, sessionsOf?: InboxDevice['sessionsOf']) {
  if (call.closed) return;
  call.closed = true;
  calls.delete(call.id);
  clearTimeout(call.timer);
  const told = new Set<ClientConnection>();
  for (const seat of seats(call)) {
    clearTimeout(seat.awayTimer);
    if (seat.client) told.add(seat.client);
    // Nobody took the call yet, so it rings on all devices.
    else if (!seat.device && sessionsOf) for (const client of sessionsOf(seat.owner)) told.add(client);
    clearSeat(seat);
  }
  for (const client of told) tell(client, call, 'closed');
  void call.router?.then((router) => router.close()).catch(() => {});
}
/** When a member leaves the server. */
export function endCalls(owner: string) {
  for (const call of calls.values()) if (seats(call).some((seat) => seat.owner === owner)) close(call);
}
/** When a connection is gone. The device can come back for a moment. */
export function leaveCalls(client: ClientConnection) {
  for (const call of calls.values()) for (const seat of seats(call)) if (seat.client === client) {
    seat.client = null;
    if (seat === call.caller && !call.callee.device) close(call);
    else seat.awayTimer = setTimeout(() => close(call), AWAY_MS);
  }
}

const describe = (transport: types.WebRtcTransport) => ({
  id: transport.id, iceParameters: transport.iceParameters, iceCandidates: transport.iceCandidates, dtlsParameters: transport.dtlsParameters
});

async function offer(call: Call, producer: types.Producer, source: Source, to: Seat) {
  const { capabilities, client, transports: { receive } } = to;
  const router = await call.router;
  if (!router || !capabilities || !receive || producer.closed || !router.canConsume({ producerId: producer.id, rtpCapabilities: capabilities })) return;
  // A device that lost its connection asks for everything again.
  for (const [id, old] of to.consumers) if (old.producerId === producer.id) {
    old.close();
    to.consumers.delete(id);
  }
  const consumer = await receive.consume({ producerId: producer.id, rtpCapabilities: capabilities, paused: true });
  to.consumers.set(consumer.id, consumer);
  consumer.on('producerclose', () => {
    to.consumers.delete(consumer.id);
    tell(to.client, call, 'stopped', { id: consumer.id });
  });
  tell(client, call, 'consumer', { id: consumer.id, producerId: producer.id, source, kind: consumer.kind, rtpParameters: consumer.rtpParameters });
}

type Request = { room?: unknown; peer?: unknown; direction?: unknown; dtls?: any; source?: unknown; rtp?: any; capabilities?: any; id?: unknown };

async function open({ client, owner, device, sessionsOf }: InboxDevice, peer: unknown, canReach: () => Promise<boolean>): Promise<object | string> {
  if (!(await getInboxSettings()).calls) return 'This server does not relay calls.';
  if (typeof peer !== 'string' || peer === owner || !await canReach()) return 'This person is not on this server.';
  for (const call of calls.values()) if (call.caller.client === client) close(call);
  if (!callsStarted.start(owner)) return 'Too many calls. Try again in a few minutes.';
  if (calls.size >= MAX_CALLS || [...calls.values()].some(({ caller }) => caller.owner === owner)) return 'All lines of this server are busy.';
  const call: Call = { id: randomBytes(32).toString('hex'), caller: createSeat(owner, client, device), callee: createSeat(peer), closed: false };
  calls.set(call.id, call);
  call.timer = setTimeout(() => close(call, sessionsOf), RING_MS);
  return { room: call.id };
}

/** Transports for one side, after the other one is there. Again when a device lost everything. */
async function connectMedia(call: Call, seat: Seat): Promise<object> {
  clearSeat(seat);
  const router = await (call.router ??= getWorker().createRouter({ mediaCodecs: CODECS }));
  const [send, receive] = await Promise.all([createWebRtcTransport(router, { purpose: 'private' }), createWebRtcTransport(router, { purpose: 'private' })]);
  if (call.closed) {
    send.close();
    receive.close();
    throw new Error('Closed');
  }
  seat.transports = { send, receive };
  return { capabilities: withoutExtras(router.rtpCapabilities), send: describe(send), receive: describe(receive), ...getClientIceConfig() };
}

async function answer(inbox: InboxDevice, type: string, p: Request, canReach: () => Promise<boolean>): Promise<object | string> {
  const { client, owner, device, sessionsOf } = inbox;
  if (type === 'call_open') return open(inbox, p.peer, canReach);
  const call = typeof p.room === 'string' ? calls.get(p.room) : undefined;
  const own = call && seats(call).find((seat) => seat.owner === owner);
  // The same for calls of others.
  if (!call || !own) return 'This call is over.';
  const other = own === call.caller ? call.callee : call.caller;

  if (type === 'call_check') return own === call.callee && !own.device ? {} : 'This call is over.';
  if (type === 'call_join') {
    if (own !== call.callee || own.device || !device) return 'Another device took this call.';
    Object.assign(own, { device, client });
    clearTimeout(call.timer);
    for (const session of sessionsOf(owner)) if (session !== client) tell(session, call, 'taken');
    tell(other.client, call, 'joined');
    return {};
  }
  if (type === 'call_leave') {
    if (own.client === client || (own === call.callee && !own.device)) close(call, sessionsOf);
    return {};
  }
  if (type === 'call_return') {
    if (!device || own.device !== device) return 'Another device took this call.';
    clearTimeout(own.awayTimer);
    own.client = client;
    return {};
  }
  if (own.client !== client || !call.callee.device) return 'This call is over.';

  switch (type) {
    case 'call_media': return connectMedia(call, own);
    case 'call_ready':
      own.capabilities = p.capabilities;
      for (const [source, producer] of other.producers) await offer(call, producer, source, own);
      return { sources: [...other.producers.keys()] };
    case 'call_stop':
      own.producers.get(p.source as Source)?.close();
      own.producers.delete(p.source as Source);
      return {};
    case 'call_resume':
      await own.consumers.get(String(p.id))?.resume();
      return {};
  }
  const transport = p.direction === 'send' || p.direction === 'receive' ? own.transports[p.direction] : undefined;
  if (!transport) return 'Invalid request.';
  switch (type) {
    case 'call_connect':
      await transport.connect({ dtlsParameters: p.dtls });
      return {};
    case 'call_restart': return { iceParameters: await transport.restartIce() };
    case 'call_produce': {
      const source = p.source as Source;
      if (p.direction !== 'send' || typeof source !== 'string' || !Object.hasOwn(KINDS, source) || p.rtp?.encodings?.length !== 1) return 'Invalid request.';
      const producer = await transport.produce({ kind: KINDS[source], rtpParameters: p.rtp });
      own.producers.get(source)?.close();
      own.producers.set(source, producer);
      await offer(call, producer, source, other);
      return { id: producer.id };
    }
  }
  return 'Invalid request.';
}

const TYPES = new Set(['open', 'check', 'join', 'leave', 'return', 'media', 'ready', 'stop', 'resume', 'connect', 'restart', 'produce'].map((name) => `call_${name}`));

export async function handleInboxCall(inbox: InboxDevice, type: string, p: any, canReach: (peer: string) => Promise<boolean>) {
  if (!TYPES.has(type) || typeof p?.request !== 'string' || p.request.length > 40) return;
  let result: object | string;
  try {
    result = await answer(inbox, type, p, () => canReach(p.peer));
  } catch {
    // Mostly nonsense for the media server, which can have addresses in its error.
    result = 'The server could not do this.';
  }
  const { ws } = inbox.client;
  if (ws.readyState !== 1) return;
  const [name, payload] = typeof result === 'string' ? ['refused', { error: result }] : ['call_answer', result];
  ws.send(JSON.stringify({ type: `dm:${name}`, payload: { ...payload, request: p.request } }));
}
