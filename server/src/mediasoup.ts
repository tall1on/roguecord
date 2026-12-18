import * as mediasoup from 'mediasoup';
import type {
  Worker,
  WorkerLogLevel,
  WorkerLogTag,
  Router,
  Transport,
  WebRtcTransport,
  Producer,
  Consumer,
} from 'mediasoup/types';

let worker: Worker;

function parsePositiveIntEnv(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (!rawValue) {
    return fallback;
  }

  const parsedValue = Number.parseInt(rawValue, 10);
  if (Number.isFinite(parsedValue) && parsedValue > 0) {
    return parsedValue;
  }

  console.warn(`[Mediasoup] Invalid positive integer in ${name}: ${rawValue}. Using fallback ${fallback}.`);
  return fallback;
}

const VIDEO_START_BITRATE_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_START_BITRATE_KBPS', 6000);
const VIDEO_MAX_BITRATE_VP8_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_VP8_KBPS', 25000);
const VIDEO_MAX_BITRATE_H264_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_H264_KBPS', 30000);
const VIDEO_MAX_BITRATE_VP9_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_VP9_KBPS', 35000);
const VIDEO_MAX_BITRATE_AV1_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_AV1_KBPS', 35000);
const TRANSPORT_MAX_INCOMING_BITRATE_BPS = parsePositiveIntEnv('MEDIA_WEBRTC_MAX_INCOMING_BITRATE_BPS', 50000000);
const TRANSPORT_INITIAL_OUTGOING_BITRATE_BPS = parsePositiveIntEnv('MEDIA_WEBRTC_INITIAL_OUTGOING_BITRATE_BPS', 100000000);

const MEDIASOUP_LOG_LEVELS: WorkerLogLevel[] = ['debug', 'warn', 'error', 'none'];

export async function createWorker(): Promise<Worker> {
  const requestedLogLevel = (process.env.MEDIASOUP_LOG_LEVEL || 'debug').trim().toLowerCase() as WorkerLogLevel;
  const logLevel: WorkerLogLevel = MEDIASOUP_LOG_LEVELS.includes(requestedLogLevel) ? requestedLogLevel : 'debug';
  const logTags: WorkerLogTag[] = [
    'info',
    'ice',
    'dtls',
    'rtp',
    'srtp',
    'rtcp',
    'rtx',
    'bwe',
    'score',
    'simulcast',
    'svc',
    'codec',
  ];

  worker = await mediasoup.createWorker({
    logLevel,
    logTags,
  });

  console.log('[WebRTC][server][mediasoup] worker created', {
    pid: worker.pid,
    logLevel,
    logTags,
  });

  worker.on('died', () => {
    console.error('mediasoup worker died, exiting in 2 seconds... [pid:%d]', worker.pid);
    setTimeout(() => process.exit(1), 2000);
  });

  return worker;
}

export function getWorker(): Worker {
  if (!worker) {
    throw new Error('Mediasoup worker not initialized');
  }
  return worker;
}

const mediaCodecs: mediasoup.types.RtpCodecCapability[] = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/VP8',
    clockRate: 90000,
    preferredPayloadType: 101,
    parameters: {
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_VP8_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/H264',
    clockRate: 90000,
    preferredPayloadType: 103,
    parameters: {
      'packetization-mode': 1,
      'profile-level-id': '42e01f',
      'level-asymmetry-allowed': 1,
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_H264_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/VP9',
    clockRate: 90000,
    preferredPayloadType: 105,
    parameters: {
      'profile-id': 0,
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_VP9_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/AV1',
    clockRate: 90000,
    preferredPayloadType: 107,
    parameters: {
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_AV1_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
];

export async function createRouter(): Promise<Router> {
  const currentWorker = getWorker();
  const router = await currentWorker.createRouter({ mediaCodecs });
  return router;
}

// State management for voice channels
export interface Peer {
  id: string;
  transports: Map<string, WebRtcTransport>;
  transportDirections: Map<string, 'send' | 'recv'>;
  producers: Map<string, Producer>;
  consumers: Map<string, Consumer>;
  isMuted?: boolean;
  isDeafened?: boolean;
}

export interface Room {
  id: string;
  type?: 'voice' | 'drive';
  router: Router;
  peers: Map<string, Peer>;
  callStartedAt?: number; // epoch ms when the active call began (first member joined); undefined when no active call
}

export const rooms = new Map<string, Room>();
const pendingRooms = new Map<string, Promise<Room>>();

export async function getOrCreateRoom(roomId: string): Promise<Room> {
  const existing = rooms.get(roomId);
  if (existing) return existing;
  const pending = pendingRooms.get(roomId);
  if (pending) return pending;
  const creation = (async () => {
    const router = await createRouter();
    const room: Room = {
      id: roomId,
      router,
      peers: new Map(),
    };
    rooms.set(roomId, room);
    return room;
  })();
  pendingRooms.set(roomId, creation);
  try {
    return await creation;
  } finally {
    pendingRooms.delete(roomId);
  }
}

export function getPeer(room: Room, peerId: string): Peer {
  let peer = room.peers.get(peerId);
  if (!peer) {
    peer = {
      id: peerId,
      transports: new Map(),
      transportDirections: new Map(),
      producers: new Map(),
      consumers: new Map(),
      isMuted: false,
      isDeafened: false,
    };
    room.peers.set(peerId, peer);
  }
  return peer;
}

export async function createWebRtcTransport(
  router: Router,
  context: Record<string, unknown> = {}
): Promise<WebRtcTransport> {
  // For remote servers, you MUST set MEDIASOUP_ANNOUNCED_IP to your public IP or domain name.
  // MEDIASOUP_LISTEN_IP defaults to 0.0.0.0 to listen on all interfaces.
  const listenIp = process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0';
  const announcedAddress = process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1';
  const portRange = { min: 10000, max: 10100 };

  console.log('[WebRTC][server][mediasoup] Creating WebRtcTransport', {
    ...context,
    listenIp,
    announcedAddress,
    listenInfos: [{ protocol: 'udp', ip: listenIp, announcedAddress, portRange }],
    enableUdp: true,
    enableTcp: false,
    preferUdp: true,
    initialAvailableOutgoingBitrate: TRANSPORT_INITIAL_OUTGOING_BITRATE_BPS,
    maxIncomingBitrate: TRANSPORT_MAX_INCOMING_BITRATE_BPS,
  });

  const transport = await router.createWebRtcTransport({
    listenInfos: [
      {
        protocol: 'udp',
        ip: listenIp,
        announcedAddress: announcedAddress,
        portRange
      }
    ],
    enableUdp: true,
    enableTcp: false,
    preferUdp: true,
    initialAvailableOutgoingBitrate: TRANSPORT_INITIAL_OUTGOING_BITRATE_BPS,
  });

  const logContext = { ...context, transportId: transport.id };
  console.log('[WebRTC][server][mediasoup] WebRtcTransport created', {
    ...logContext,
    iceRole: transport.iceRole,
    iceParameters: {
      usernameFragment: transport.iceParameters.usernameFragment,
      iceLite: transport.iceParameters.iceLite,
      passwordLength: transport.iceParameters.password?.length ?? 0,
    },
    iceCandidates: transport.iceCandidates,
    dtlsParameters: {
      role: transport.dtlsParameters.role,
      fingerprints: transport.dtlsParameters.fingerprints.map((fingerprint) => ({
        algorithm: fingerprint.algorithm,
        valuePrefix: fingerprint.value.slice(0, 16),
      })),
    },
  });

  transport.on('icestatechange', (iceState) => {
    console.log('[WebRTC][server][mediasoup] transport icestatechange', {
      ...logContext,
      iceState,
      selectedTuple: transport.iceSelectedTuple ?? null,
    });
  });
  transport.on('iceselectedtuplechange', (tuple) => {
    console.log('[WebRTC][server][mediasoup] transport iceselectedtuplechange', {
      ...logContext,
      tuple,
    });
  });
  transport.on('dtlsstatechange', (dtlsState) => {
    console.log('[WebRTC][server][mediasoup] transport dtlsstatechange', {
      ...logContext,
      dtlsState,
    });
  });
  transport.on('sctpstatechange', (sctpState) => {
    console.log('[WebRTC][server][mediasoup] transport sctpstatechange', {
      ...logContext,
      sctpState,
    });
  });
  transport.observer.on('close', () => {
    console.log('[WebRTC][server][mediasoup] transport observer close', {
      ...logContext,
      iceState: transport.iceState,
      dtlsState: transport.dtlsState,
    });
  });

  try {
    await transport.setMaxIncomingBitrate(TRANSPORT_MAX_INCOMING_BITRATE_BPS);
    console.log('[WebRTC][server][mediasoup] transport max incoming bitrate set', {
      ...logContext,
      maxIncomingBitrate: TRANSPORT_MAX_INCOMING_BITRATE_BPS,
    });
  } catch (error) {
    console.warn('[Mediasoup] Failed to set max incoming bitrate for WebRTC transport', {
      ...logContext,
      maxIncomingBitrate: TRANSPORT_MAX_INCOMING_BITRATE_BPS,
      error,
    });
  }

  return transport;
}
