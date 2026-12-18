import * as mediasoup from 'mediasoup';
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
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
import { getClientIceConfig, type ClientIceConfig } from './turn';

let worker: Worker;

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

const extractTurnHost = (rawUrl: string): string | null => {
  const match = rawUrl.match(/^turns?:(?:[^@/]+@)?(\[[^\]]+\]|[^:?]+)(?::\d+)?/i);
  if (!match?.[1]) {
    return null;
  }
  return match[1].replace(/^\[|\]$/g, '');
};

const getLocalIPv4Addresses = (): Array<{ interfaceName: string; address: string }> => {
  const addresses: Array<{ interfaceName: string; address: string }> = [];
  for (const [interfaceName, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push({ interfaceName, address: entry.address });
      }
    }
  }
  const virtualInterfacePattern = /^(docker|br-|veth|virbr|vmnet|vboxnet|tun|tap|wg|tailscale|zt|utun|ham)/i;
  return addresses.sort((left, right) => {
    const leftVirtual = virtualInterfacePattern.test(left.interfaceName) ? 1 : 0;
    const rightVirtual = virtualInterfacePattern.test(right.interfaceName) ? 1 : 0;
    return leftVirtual - rightVirtual;
  });
};

const resolveMediasoupAnnouncedAddress = async (
  configuredAddress: string,
  relayOnly: boolean,
  iceConfig: ClientIceConfig
): Promise<string> => {
  const explicitRelayAddress = relayOnly ? process.env.MEDIASOUP_RELAY_ANNOUNCED_IP?.trim() : '';
  if (explicitRelayAddress) {
    console.log('[WebRTC][server][mediasoup] Using MEDIASOUP_RELAY_ANNOUNCED_IP for relay mode', {
      configuredAnnouncedAddress: configuredAddress,
      relayAnnouncedAddress: explicitRelayAddress,
    });
    return explicitRelayAddress;
  }

  const localAddressSet = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.address) {
        localAddressSet.add(entry.address);
      }
    }
  }

  const announcedHost = configuredAddress.trim().replace(/^\[|\]$/g, '');
  const resolvedAnnounced = await resolveHostAddresses(announcedHost);
  const preferredResolved = resolvedAnnounced.find((address) => net.isIP(address) === 4)
    ?? resolvedAnnounced[0]
    ?? null;
  const locallyBoundAnnounced = resolvedAnnounced.find((address) => localAddressSet.has(address))
    ?? (localAddressSet.has(announcedHost) ? announcedHost : null);

  if (!relayOnly) {
    if (locallyBoundAnnounced) {
      return locallyBoundAnnounced;
    }
    if (preferredResolved) {
      if (preferredResolved !== announcedHost) {
        console.log('[WebRTC][server][mediasoup] Resolved MEDIASOUP_ANNOUNCED_IP hostname to IP address', {
          configuredAnnouncedAddress: configuredAddress,
          resolvedAddress: preferredResolved,
          allResolvedAddresses: resolvedAnnounced,
        });
      }
      return preferredResolved;
    }
    return configuredAddress;
  }

  if (locallyBoundAnnounced) {
    return locallyBoundAnnounced;
  }
  if (!preferredResolved) {
    return configuredAddress;
  }

  const turnUrls = iceConfig.iceServers?.flatMap((server) => server.urls) ?? [];
  const turnHosts = [...new Set(turnUrls.map(extractTurnHost).filter((host): host is string => Boolean(host)))];
  const turnResolved = new Set<string>();
  for (const turnHost of turnHosts) {
    for (const address of await resolveHostAddresses(turnHost)) {
      turnResolved.add(address);
    }
  }
  const sharesAddressWithTurn = turnHosts.some((turnHost) => turnHost.toLowerCase() === announcedHost.toLowerCase())
    || resolvedAnnounced.some((address) => turnResolved.has(address));
  if (!sharesAddressWithTurn) {
    console.log('[WebRTC][server][mediasoup] NAT detected but TURN is on a different address; keeping MEDIASOUP_ANNOUNCED_IP', {
      announcedHost,
      resolvedAnnounced,
      resolvedAddress: preferredResolved,
      turnHosts,
      turnResolved: [...turnResolved],
    });
    return preferredResolved;
  }

  const localIPv4Addresses = getLocalIPv4Addresses();
  const chosen = localIPv4Addresses[0];
  if (!chosen) {
    console.warn('[WebRTC][server][mediasoup] NAT detected with co-located TURN but no local IPv4 address was found; keeping MEDIASOUP_ANNOUNCED_IP', {
      announcedHost,
      resolvedAnnounced,
      turnHosts,
    });
    return preferredResolved;
  }

  console.log('[WebRTC][server][mediasoup] NAT detected with co-located TURN: advertising local IPv4 for relay mode', {
    configuredAnnouncedAddress: configuredAddress,
    resolvedAnnounced,
    resolvedAddress: preferredResolved,
    turnHosts,
    turnResolved: [...turnResolved],
    chosenInterface: chosen.interfaceName,
    chosenLocalAddress: chosen.address,
    otherLocalAddresses: localIPv4Addresses.slice(1).map((entry) => `${entry.interfaceName}:${entry.address}`),
  });
  return chosen.address;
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

export async function logMediasoupNetworkConfig(): Promise<void> {
  const configuredAddress = process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1';
  const iceConfig = getClientIceConfig();
  const relayOnly = iceConfig.iceTransportPolicy === 'relay'
    && Boolean(iceConfig.iceServers?.some((server) => server.urls.length > 0));
  const resolvedAddress = await resolveMediasoupAnnouncedAddress(configuredAddress, relayOnly, iceConfig);

  console.log('[WebRTC][server][mediasoup] Network configuration resolved', {
    listenIp: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
    configuredAnnouncedAddress: configuredAddress,
    effectiveAnnouncedAddress: resolvedAddress,
    relayOnly,
    relayAddressOverride: process.env.MEDIASOUP_RELAY_ANNOUNCED_IP?.trim() || null,
    localIPv4Addresses: getLocalIPv4Addresses().map((entry) => ({
      interface: entry.interfaceName,
      address: entry.address,
    })),
    turnUrls: iceConfig.iceServers?.flatMap((server) => server.urls) ?? [],
    iceTransportPolicy: iceConfig.iceTransportPolicy ?? null,
  });
}

export async function createWebRtcTransport(
  router: Router,
  context: Record<string, unknown> = {},
  options: { iceConfig?: ClientIceConfig } = {}
): Promise<WebRtcTransport> {
  // For remote servers, you MUST set MEDIASOUP_ANNOUNCED_IP to your public IP or domain name.
  // MEDIASOUP_LISTEN_IP defaults to 0.0.0.0 to listen on all interfaces.
  const listenIp = process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0';
  const configuredAnnouncedAddress = process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1';
  const iceConfig = options.iceConfig ?? getClientIceConfig();
  const relayOnly = iceConfig.iceTransportPolicy === 'relay'
    && Boolean(iceConfig.iceServers?.some((server) => server.urls.length > 0));
  const announcedAddress = await resolveMediasoupAnnouncedAddress(configuredAnnouncedAddress, relayOnly, iceConfig);
  const portRange = { min: 10000, max: 10100 };

  console.log('[WebRTC][server][mediasoup] Creating WebRtcTransport', {
    ...context,
    listenIp,
    configuredAnnouncedAddress,
    announcedAddress,
    relayOnly,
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
