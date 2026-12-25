import * as mediasoup from 'mediasoup';
import net from 'node:net';
import dns from 'node:dns/promises';
import type {
  Worker,
  WorkerLogLevel,
  WorkerLogTag,
  Router,
  Transport,
  WebRtcTransport,
  WebRtcTransportOptions,
  Producer,
  Consumer,
  RtpCapabilities,
} from 'mediasoup/types';
import { getClientIceConfig } from './turn';
import type { ClientConnection } from './ws/connectionManager';

let worker: Worker;

const logMedia = (message: string, data: Record<string, unknown>) => {
  try {
    console.log(`[WebRTC][server][mediasoup] ${message} ${JSON.stringify(data)}`);
  } catch {
    console.log(`[WebRTC][server][mediasoup] ${message}`, data);
  }
};

const resolveHostAddresses = async (hostname: string): Promise<string[]> => {
  const normalized = hostname.trim().replace(/^\[|\]$/g, '');
  if (!normalized) {
    return [];
  }
  if (net.isIP(normalized)) {
    return [normalized];
  }
  try {
    const results = await dns.lookup(normalized, { all: true });
    return results.map((result) => result.address);
  } catch (error) {
    console.warn('[WebRTC][server][mediasoup] DNS lookup failed', { hostname: normalized, error });
    return [];
  }
};

const resolveMediasoupAnnouncedAddress = async (configuredAddress: string): Promise<string> => {
  const ignoredRelayAddress = process.env.MEDIASOUP_RELAY_ANNOUNCED_IP?.trim();
  if (ignoredRelayAddress) {
    console.warn(
      '[WebRTC][server][mediasoup] MEDIASOUP_RELAY_ANNOUNCED_IP is ignored: advertise the public MEDIASOUP_ANNOUNCED_IP and set external-ip=PUBLIC_IP/PRIVATE_IP in turnserver.conf so Coturn rewrites peer addresses between public and LAN'
    );
  }

  const announcedHost = configuredAddress.trim().replace(/^\[|\]$/g, '');
  const resolvedAddresses = await resolveHostAddresses(announcedHost);
  const preferredAddress = resolvedAddresses.find((address) => net.isIP(address) === 4)
    ?? resolvedAddresses[0]
    ?? null;
  if (!preferredAddress) {
    return configuredAddress;
  }
  if (preferredAddress !== announcedHost) {
    logMedia('Resolved MEDIASOUP_ANNOUNCED_IP hostname to IP address', {
      configuredAnnouncedAddress: configuredAddress,
      resolvedAddress: preferredAddress,
      allResolvedAddresses: resolvedAddresses,
    });
  }
  return preferredAddress;
};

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
const VIDEO_MAX_BITRATE_VP8_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_VP8_KBPS', 50000);
const VIDEO_MAX_BITRATE_H264_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_H264_KBPS', 50000);
const VIDEO_MAX_BITRATE_VP9_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_VP9_KBPS', 50000);
const VIDEO_MAX_BITRATE_AV1_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_AV1_KBPS', 50000);
const VIDEO_MAX_BITRATE_H265_KBPS = parsePositiveIntEnv('MEDIA_VIDEO_MAX_BITRATE_H265_KBPS', 50000);
const TRANSPORT_MAX_INCOMING_BITRATE_BPS = parsePositiveIntEnv('MEDIA_WEBRTC_MAX_INCOMING_BITRATE_BPS', 100000000);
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

const h264Codec = (profileLevelId: string, preferredPayloadType: number): mediasoup.types.RtpCodecCapability => ({
  kind: 'video',
  mimeType: 'video/H264',
  clockRate: 90000,
  preferredPayloadType,
  parameters: {
    'packetization-mode': 1,
    'profile-level-id': profileLevelId,
    'level-asymmetry-allowed': 1,
    'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
    'x-google-max-bitrate': VIDEO_MAX_BITRATE_H264_KBPS,
  },
} as mediasoup.types.RtpCodecCapability);

// Codec priority: AV1 > H265 (when supported) > H264 > VP9 > VP8. mediasoup-client prefers the
// router capabilities order (Device.load uses preferLocalCodecsOrder=false), so the first entry
// here is the codec producers and consumers negotiate when both sides support it.
//
// Every video codec gets an explicit high payload type (118-126) so mediasoup's automatic RTX
// allocation (which shifts from the low end of the dynamic range: 101, 102, ...) never collides
// with a not-yet-processed codec's preferred payload type.
const requestedMediaCodecs: mediasoup.types.RtpCodecCapability[] = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/AV1',
    clockRate: 90000,
    preferredPayloadType: 126,
    parameters: {
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_AV1_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/H265',
    clockRate: 90000,
    preferredPayloadType: 125,
    parameters: {
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_H265_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  h264Codec('42e01f', 124),
  h264Codec('42001f', 123),
  h264Codec('4d001f', 122),
  h264Codec('4d0032', 121),
  h264Codec('640032', 120),
  {
    kind: 'video',
    mimeType: 'video/VP9',
    clockRate: 90000,
    preferredPayloadType: 119,
    parameters: {
      'profile-id': 0,
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_VP9_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
  {
    kind: 'video',
    mimeType: 'video/VP8',
    clockRate: 90000,
    preferredPayloadType: 118,
    parameters: {
      'x-google-start-bitrate': VIDEO_START_BITRATE_KBPS,
      'x-google-max-bitrate': VIDEO_MAX_BITRATE_VP8_KBPS,
    },
  } as mediasoup.types.RtpCodecCapability,
];

const supportedVideoMimeTypes = new Set(
  (mediasoup.getSupportedRtpCapabilities().codecs ?? [])
    .filter((codec) => codec.kind === 'video')
    .map((codec) => codec.mimeType.toLowerCase())
);

const mediaCodecs = requestedMediaCodecs.filter((codec) =>
  codec.kind !== 'video' || supportedVideoMimeTypes.has(codec.mimeType.toLowerCase())
);

const skippedCodecs = requestedMediaCodecs.filter((codec) => !mediaCodecs.includes(codec));
if (skippedCodecs.length > 0) {
  const skippedH265 = skippedCodecs.some((codec) => codec.mimeType.toLowerCase() === 'video/h265');
  console.warn(
    `[Mediasoup] Video codec(s) not supported by this mediasoup worker build were skipped: ${skippedCodecs.map((codec) => codec.mimeType).join(', ')}${skippedH265 ? ' (mediasoup removed H265 in 3.16.6)' : ''}`
  );
}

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
  offers?: Map<string, { id: string; transportId: string; viewers: Map<Peer, string>; codecs?: string }>;
  /** What this peer can receive; unknown for older clients. */
  rtpCapabilities?: RtpCapabilities;
  consumers: Map<string, Consumer>;
  isMuted?: boolean;
  isDeafened?: boolean;
  /** Muted or deafened by somebody else. */
  isServerMuted?: boolean;
  isServerDeafened?: boolean;
  /** Undefined for clients that do not know moves, whispering and the like. */
  voiceVersion?: number;
  /** Was moved here by somebody, and can come back after a dropped connection. */
  wasMoved?: boolean;
  /** Was moved here without the right to connect, and stays anyway. */
  isGuest?: boolean;
  /** Holds the push to talk key. Only matters without the right to use voice activity. */
  isTalking?: boolean;
  isPriority?: boolean;
  isWhispering?: boolean;
  /** Epoch ms of the last sign of life, for the AFK channel. */
  lastActiveAt?: number;
  ownerClient?: ClientConnection;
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

export async function logMediasoupNetworkConfig(): Promise<void> {
  const configuredAddress = process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1';
  const iceConfig = getClientIceConfig();
  const resolvedAddress = await resolveMediasoupAnnouncedAddress(configuredAddress);

  logMedia('Network configuration resolved', {
    listenIp: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
    configuredAnnouncedAddress: configuredAddress,
    effectiveAnnouncedAddress: resolvedAddress,
    turnUrls: iceConfig.iceServers?.flatMap((server) => server.urls) ?? [],
    iceTransportPolicy: iceConfig.iceTransportPolicy ?? null,
    ignoredRelayAnnouncedIp: process.env.MEDIASOUP_RELAY_ANNOUNCED_IP?.trim() || null,
  });
}

/** Browsers never send anything to this port, so a call on it would stay silent. It is the only one like this in the range. */
const BLOCKED_PORT = 10080;

/** Creates a transport on a port that browsers can use. */
export async function createReachableTransport(router: Pick<Router, 'createWebRtcTransport'>, options: WebRtcTransportOptions): Promise<WebRtcTransport> {
  const transport = await router.createWebRtcTransport(options);
  if (!transport.iceCandidates.some(({ port }) => port === BLOCKED_PORT)) return transport;
  // It keeps the port until the other one exists, which therefore gets a different one.
  try {
    return await router.createWebRtcTransport(options);
  } finally {
    transport.close();
  }
}

export async function createWebRtcTransport(
  router: Router,
  context: Record<string, unknown> = {}
): Promise<WebRtcTransport> {
  // For remote servers, you MUST set MEDIASOUP_ANNOUNCED_IP to your public IP or domain name.
  // MEDIASOUP_LISTEN_IP defaults to 0.0.0.0 to listen on all interfaces.
  const listenIp = process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0';
  const configuredAnnouncedAddress = process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1';
  const announcedAddress = await resolveMediasoupAnnouncedAddress(configuredAnnouncedAddress);
  const portRange = { min: 10000, max: 10100 };

  logMedia('Creating WebRtcTransport', {
    ...context,
    listenIp,
    configuredAnnouncedAddress,
    announcedAddress,
    listenInfos: [{ protocol: 'udp', ip: listenIp, announcedAddress, portRange }],
    enableUdp: true,
    enableTcp: false,
    preferUdp: true,
    initialAvailableOutgoingBitrate: TRANSPORT_INITIAL_OUTGOING_BITRATE_BPS,
    maxIncomingBitrate: TRANSPORT_MAX_INCOMING_BITRATE_BPS,
  });

  const transport = await createReachableTransport(router, {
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
    iceConsentTimeout: 60,
  });

  const logContext = { ...context, transportId: transport.id };
  logMedia('WebRtcTransport created', {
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
    logMedia('transport icestatechange', {
      ...logContext,
      iceState,
      selectedTuple: transport.iceSelectedTuple ?? null,
    });
  });
  transport.on('iceselectedtuplechange', (tuple) => {
    logMedia('transport iceselectedtuplechange', {
      ...logContext,
      tuple,
    });
  });
  transport.on('dtlsstatechange', (dtlsState) => {
    logMedia('transport dtlsstatechange', {
      ...logContext,
      dtlsState,
    });
  });
  transport.on('sctpstatechange', (sctpState) => {
    logMedia('transport sctpstatechange', {
      ...logContext,
      sctpState,
    });
  });
  transport.observer.on('close', () => {
    logMedia('transport observer close', {
      ...logContext,
      iceState: transport.iceState,
      dtlsState: transport.dtlsState,
    });
  });

  try {
    await transport.setMaxIncomingBitrate(TRANSPORT_MAX_INCOMING_BITRATE_BPS);
    logMedia('transport max incoming bitrate set', {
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
