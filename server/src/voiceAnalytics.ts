import crypto from 'node:crypto';
import type { Room } from './mediasoup';
import { connectionManager } from './ws/connectionManager';

export type ClientCandidateStats = {
  candidate_type: string | null;
  protocol: string | null;
  address: string | null;
  port: number | null;
  network_type: string | null;
  url: string | null;
  priority: number | null;
};

export type ClientCandidatePairStats = {
  state: string | null;
  nominated: boolean;
  protocol: string | null;
  relay_protocol: string | null;
  current_round_trip_time_ms: number | null;
  available_outgoing_bitrate_bps: number | null;
  available_incoming_bitrate_bps: number | null;
  total_round_trip_time_ms: number | null;
  bytes_sent: number;
  bytes_received: number;
  packets_sent: number;
  packets_received: number;
  requests_sent: number;
  responses_received: number;
  local_candidate: ClientCandidateStats | null;
  remote_candidate: ClientCandidateStats | null;
};

export type ClientMediaStreamStats = {
  kind: string | null;
  direction: string | null;
  codec: string | null;
  ssrc: number | null;
  mid: string | null;
  rid: string | null;
  track_id: string | null;
  bitrate_kbps: number | null;
  bytes: number;
  packets: number;
  packets_lost: number;
  packet_loss_percent: number | null;
  jitter_ms: number | null;
  audio_level: number | null;
  total_audio_energy: number | null;
  frame_width: number | null;
  frame_height: number | null;
  frames_per_second: number | null;
  frames_dropped: number | null;
  frames_encoded: number | null;
  frames_decoded: number | null;
  key_frames_encoded: number | null;
  key_frames_decoded: number | null;
  quality_limitation_reason: string | null;
  nack_count: number | null;
  pli_count: number | null;
  fir_count: number | null;
};

export type ClientTransportStats = {
  direction: 'send' | 'recv';
  transport_id: string | null;
  connection_state: string | null;
  ice_connection_state: string | null;
  ice_gathering_state: string | null;
  dtls_state: string | null;
  ice_state: string | null;
  out_bitrate_kbps: number;
  in_bitrate_kbps: number;
  bytes_sent: number;
  bytes_received: number;
  packets_sent: number;
  packets_received: number;
  selected_candidate_pair: ClientCandidatePairStats | null;
  local_candidates: ClientCandidateStats[];
  remote_candidates: ClientCandidateStats[];
  streams: ClientMediaStreamStats[];
};

export type SanitizedVoiceClientStats = {
  client_timestamp: number | null;
  transports: ClientTransportStats[];
};

export type StoredVoiceClientStats = {
  receivedAt: number;
  clientTimestamp: number | null;
  data: SanitizedVoiceClientStats;
};

const reportsByChannel = new Map<string, Map<string, StoredVoiceClientStats>>();

const asRecord = (value: unknown): Record<string, any> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, any>;
};

const finiteNumber = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return value;
};

const nonNegativeNumber = (value: unknown, fallback = 0): number => {
  const parsed = finiteNumber(value);
  if (parsed === null || parsed < 0) {
    return fallback;
  }
  return parsed;
};

const roundNumber = (value: unknown, digits = 2): number | null => {
  const parsed = finiteNumber(value);
  if (parsed === null) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(parsed * factor) / factor;
};

const stringOrNull = (value: unknown, maxLength = 128): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.slice(0, maxLength);
};

const sanitizeUrl = (value: unknown): string | null => {
  const raw = stringOrNull(value, 256);
  if (!raw) {
    return null;
  }
  return raw
    .replace(/^((?:turns?|stuns?):)[^/@\s]+@/i, '$1//')
    .replace(/\/\/[^/@\s]+@/g, '//');
};

export function anonymizeIpAddress(value: unknown): string | null {
  const raw = stringOrNull(value, 256);
  if (!raw) {
    return null;
  }

  let normalized = raw.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (normalized.toLowerCase().startsWith('::ffff:')) {
    normalized = normalized.slice('::ffff:'.length);
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) {
    const octets = normalized.split('.');
    return `${octets[0]}.${octets[1]}.x.x`;
  }

  if (normalized.includes(':') && /^[0-9a-fA-F:]+$/.test(normalized)) {
    const parts = normalized.split(':').filter(Boolean);
    if (parts.length === 0) {
      return 'xxxx:xxxx:xxxx:xxxx:xxxx:xxxx:xxxx:xxxx';
    }
    const prefix = parts.slice(0, 2).join(':');
    return `${prefix}:xxxx:xxxx:xxxx:xxxx`;
  }

  if (normalized.toLowerCase().endsWith('.local')) {
    return 'hidden.local';
  }

  return null;
}

const sanitizeCandidate = (value: unknown): ClientCandidateStats | null => {
  const candidate = asRecord(value);
  if (!candidate) {
    return null;
  }
  return {
    candidate_type: stringOrNull(candidate.candidate_type ?? candidate.candidateType, 32),
    protocol: stringOrNull(candidate.protocol, 16),
    address: anonymizeIpAddress(candidate.address),
    port: finiteNumber(candidate.port),
    network_type: stringOrNull(candidate.network_type ?? candidate.networkType, 32),
    url: sanitizeUrl(candidate.url),
    priority: finiteNumber(candidate.priority),
  };
};

const sanitizeCandidatePair = (value: unknown): ClientCandidatePairStats | null => {
  const pair = asRecord(value);
  if (!pair) {
    return null;
  }
  return {
    state: stringOrNull(pair.state, 32),
    nominated: Boolean(pair.nominated),
    protocol: stringOrNull(pair.protocol, 16),
    relay_protocol: stringOrNull(pair.relay_protocol ?? pair.relayProtocol, 32),
    current_round_trip_time_ms: roundNumber(pair.current_round_trip_time_ms ?? pair.currentRoundTripTimeMs, 2),
    available_outgoing_bitrate_bps: roundNumber(pair.available_outgoing_bitrate_bps ?? pair.availableOutgoingBitrateBps, 0),
    available_incoming_bitrate_bps: roundNumber(pair.available_incoming_bitrate_bps ?? pair.availableIncomingBitrateBps, 0),
    total_round_trip_time_ms: roundNumber(pair.total_round_trip_time_ms ?? pair.totalRoundTripTimeMs, 2),
    bytes_sent: nonNegativeNumber(pair.bytes_sent ?? pair.bytesSent),
    bytes_received: nonNegativeNumber(pair.bytes_received ?? pair.bytesReceived),
    packets_sent: nonNegativeNumber(pair.packets_sent ?? pair.packetsSent),
    packets_received: nonNegativeNumber(pair.packets_received ?? pair.packetsReceived),
    requests_sent: nonNegativeNumber(pair.requests_sent ?? pair.requestsSent),
    responses_received: nonNegativeNumber(pair.responses_received ?? pair.responsesReceived),
    local_candidate: sanitizeCandidate(pair.local_candidate ?? pair.localCandidate),
    remote_candidate: sanitizeCandidate(pair.remote_candidate ?? pair.remoteCandidate),
  };
};

const sanitizeMediaStream = (value: unknown): ClientMediaStreamStats | null => {
  const stream = asRecord(value);
  if (!stream) {
    return null;
  }
  return {
    kind: stringOrNull(stream.kind, 16),
    direction: stringOrNull(stream.direction, 16),
    codec: stringOrNull(stream.codec, 64),
    ssrc: finiteNumber(stream.ssrc),
    mid: stringOrNull(stream.mid, 32),
    rid: stringOrNull(stream.rid, 32),
    track_id: stringOrNull(stream.track_id ?? stream.trackId, 128),
    bitrate_kbps: roundNumber(stream.bitrate_kbps ?? stream.bitrateKbps, 2),
    bytes: nonNegativeNumber(stream.bytes),
    packets: nonNegativeNumber(stream.packets),
    packets_lost: nonNegativeNumber(stream.packets_lost ?? stream.packetsLost),
    packet_loss_percent: roundNumber(stream.packet_loss_percent ?? stream.packetLossPercent, 2),
    jitter_ms: roundNumber(stream.jitter_ms ?? stream.jitterMs, 2),
    audio_level: roundNumber(stream.audio_level ?? stream.audioLevel, 4),
    total_audio_energy: roundNumber(stream.total_audio_energy ?? stream.totalAudioEnergy, 4),
    frame_width: finiteNumber(stream.frame_width ?? stream.frameWidth),
    frame_height: finiteNumber(stream.frame_height ?? stream.frameHeight),
    frames_per_second: roundNumber(stream.frames_per_second ?? stream.framesPerSecond, 2),
    frames_dropped: finiteNumber(stream.frames_dropped ?? stream.framesDropped),
    frames_encoded: finiteNumber(stream.frames_encoded ?? stream.framesEncoded),
    frames_decoded: finiteNumber(stream.frames_decoded ?? stream.framesDecoded),
    key_frames_encoded: finiteNumber(stream.key_frames_encoded ?? stream.keyFramesEncoded),
    key_frames_decoded: finiteNumber(stream.key_frames_decoded ?? stream.keyFramesDecoded),
    quality_limitation_reason: stringOrNull(stream.quality_limitation_reason ?? stream.qualityLimitationReason, 32),
    nack_count: finiteNumber(stream.nack_count ?? stream.nackCount),
    pli_count: finiteNumber(stream.pli_count ?? stream.pliCount),
    fir_count: finiteNumber(stream.fir_count ?? stream.firCount),
  };
};

const sanitizeTransport = (value: unknown): ClientTransportStats | null => {
  const transport = asRecord(value);
  if (!transport) {
    return null;
  }
  const direction = transport.direction === 'recv' ? 'recv' : 'send';
  const localCandidates = Array.isArray(transport.local_candidates ?? transport.localCandidates)
    ? (transport.local_candidates ?? transport.localCandidates)
      .slice(0, 20)
      .map(sanitizeCandidate)
      .filter((candidate: ClientCandidateStats | null): candidate is ClientCandidateStats => candidate !== null)
    : [];
  const remoteCandidates = Array.isArray(transport.remote_candidates ?? transport.remoteCandidates)
    ? (transport.remote_candidates ?? transport.remoteCandidates)
      .slice(0, 20)
      .map(sanitizeCandidate)
      .filter((candidate: ClientCandidateStats | null): candidate is ClientCandidateStats => candidate !== null)
    : [];
  const streams = Array.isArray(transport.streams)
    ? transport.streams
      .slice(0, 40)
      .map(sanitizeMediaStream)
      .filter((stream: ClientMediaStreamStats | null): stream is ClientMediaStreamStats => stream !== null)
    : [];

  return {
    direction,
    transport_id: stringOrNull(transport.transport_id ?? transport.transportId, 128),
    connection_state: stringOrNull(transport.connection_state ?? transport.connectionState, 32),
    ice_connection_state: stringOrNull(transport.ice_connection_state ?? transport.iceConnectionState, 32),
    ice_gathering_state: stringOrNull(transport.ice_gathering_state ?? transport.iceGatheringState, 32),
    dtls_state: stringOrNull(transport.dtls_state ?? transport.dtlsState, 32),
    ice_state: stringOrNull(transport.ice_state ?? transport.iceState, 32),
    out_bitrate_kbps: roundNumber(transport.out_bitrate_kbps ?? transport.outBitrateKbps, 2) ?? 0,
    in_bitrate_kbps: roundNumber(transport.in_bitrate_kbps ?? transport.inBitrateKbps, 2) ?? 0,
    bytes_sent: nonNegativeNumber(transport.bytes_sent ?? transport.bytesSent),
    bytes_received: nonNegativeNumber(transport.bytes_received ?? transport.bytesReceived),
    packets_sent: nonNegativeNumber(transport.packets_sent ?? transport.packetsSent),
    packets_received: nonNegativeNumber(transport.packets_received ?? transport.packetsReceived),
    selected_candidate_pair: sanitizeCandidatePair(transport.selected_candidate_pair ?? transport.selectedCandidatePair),
    local_candidates: localCandidates,
    remote_candidates: remoteCandidates,
    streams,
  };
};

export function sanitizeVoiceClientStats(payload: unknown): SanitizedVoiceClientStats | null {
  const record = asRecord(payload);
  if (!record) {
    return null;
  }
  const rawStats = asRecord(record.stats) ?? record;
  const transports = Array.isArray(rawStats.transports)
    ? rawStats.transports
      .slice(0, 4)
      .map(sanitizeTransport)
      .filter((transport: ClientTransportStats | null): transport is ClientTransportStats => transport !== null)
    : [];

  return {
    client_timestamp: finiteNumber(record.timestamp ?? record.client_timestamp ?? record.clientTimestamp),
    transports,
  };
}

export function storeVoiceClientStats(
  channelId: string,
  userId: string,
  payload: unknown
): StoredVoiceClientStats | null {
  const data = sanitizeVoiceClientStats(payload);
  if (!data) {
    return null;
  }
  let channelReports = reportsByChannel.get(channelId);
  if (!channelReports) {
    channelReports = new Map();
    reportsByChannel.set(channelId, channelReports);
  }
  const stored: StoredVoiceClientStats = {
    receivedAt: Date.now(),
    clientTimestamp: data.client_timestamp,
    data,
  };
  channelReports.set(userId, stored);
  return stored;
}

export function getVoiceClientStats(channelId: string, userId: string): StoredVoiceClientStats | null {
  return reportsByChannel.get(channelId)?.get(userId) ?? null;
}

export function removeVoiceClientStats(channelId: string, userId: string): void {
  const channelReports = reportsByChannel.get(channelId);
  if (!channelReports) {
    return;
  }
  channelReports.delete(userId);
  if (channelReports.size === 0) {
    reportsByChannel.delete(channelId);
  }
}

export function clearVoiceChannelStats(channelId: string): void {
  reportsByChannel.delete(channelId);
}

type ServerSelectedTuple = {
  local_ip: string | null;
  local_port: number | null;
  remote_ip: string | null;
  remote_port: number | null;
  protocol: string | null;
};

export type ServerTransportAnalytics = {
  transport_id: string;
  direction: 'send' | 'recv' | null;
  ice_state: string;
  dtls_state: string;
  selected_tuple: ServerSelectedTuple | null;
  bytes_received: number;
  recv_bitrate_kbps: number;
  bytes_sent: number;
  send_bitrate_kbps: number;
  rtp_bytes_received: number;
  rtp_recv_bitrate_kbps: number;
  rtp_bytes_sent: number;
  rtp_send_bitrate_kbps: number;
  available_incoming_bitrate_bps: number | null;
  available_outgoing_bitrate_bps: number | null;
};

export type ServerProducerAnalytics = {
  producer_id: string;
  kind: string;
  source: string | null;
  paused: boolean;
  score: unknown;
  stats: Array<{
    ssrc: number | null;
    rid: string | null;
    kind: string | null;
    mime_type: string | null;
    bitrate_kbps: number;
    packet_count: number;
    byte_count: number;
    packets_lost: number;
    fraction_lost: number;
    jitter: number | null;
    round_trip_time: number | null;
    score: number | null;
  }>;
};

export type ServerConsumerAnalytics = {
  consumer_id: string;
  producer_id: string;
  kind: string;
  source: string | null;
  paused: boolean;
  producer_paused: boolean;
  stats: Array<{
    ssrc: number | null;
    rid: string | null;
    kind: string | null;
    mime_type: string | null;
    bitrate_kbps: number;
    packet_count: number;
    byte_count: number;
    packets_lost: number;
    fraction_lost: number;
    jitter: number | null;
    round_trip_time: number | null;
    score: number | null;
  }>;
};

export type RoomAnalyticsParticipant = {
  anonymous_id: string;
  connection_ip: string | null;
  client_report_age_ms: number | null;
  client_report_stale: boolean;
  client: SanitizedVoiceClientStats | null;
  server: {
    transports: ServerTransportAnalytics[];
    producers: ServerProducerAnalytics[];
    consumers: ServerConsumerAnalytics[];
  };
};

export type VoiceRoomAnalytics = {
  channel_id: string;
  generated_at: number;
  call_started_at: number | null;
  error?: string;
  summary: {
    participants: number;
    clients_reporting: number;
    relayed_participants: number;
    direct_participants: number;
    total_out_bitrate_kbps: number;
    total_in_bitrate_kbps: number;
    avg_ping_ms: number | null;
    server_ice_states: Record<string, number>;
    server_dtls_states: Record<string, number>;
    client_connection_states: Record<string, number>;
    total_producers: number;
    total_consumers: number;
    audio_streams: number;
    video_streams: number;
  };
  participants: RoomAnalyticsParticipant[];
};

const incrementCount = (counts: Record<string, number>, key: string | null | undefined) => {
  const normalized = key || 'unknown';
  counts[normalized] = (counts[normalized] ?? 0) + 1;
};

const getTransportServerStats = async (transport: any): Promise<Partial<ServerTransportAnalytics>> => {
  try {
    const stats = await transport.getStats();
    const first = Array.isArray(stats) ? stats[0] : null;
    if (!first) {
      return {};
    }
    return {
      bytes_received: nonNegativeNumber(first.bytesReceived),
      recv_bitrate_kbps: Math.round(nonNegativeNumber(first.recvBitrate) / 10) / 100,
      bytes_sent: nonNegativeNumber(first.bytesSent),
      send_bitrate_kbps: Math.round(nonNegativeNumber(first.sendBitrate) / 10) / 100,
      rtp_bytes_received: nonNegativeNumber(first.rtpBytesReceived),
      rtp_recv_bitrate_kbps: Math.round(nonNegativeNumber(first.rtpRecvBitrate) / 10) / 100,
      rtp_bytes_sent: nonNegativeNumber(first.rtpBytesSent),
      rtp_send_bitrate_kbps: Math.round(nonNegativeNumber(first.rtpSendBitrate) / 10) / 100,
      available_incoming_bitrate_bps: finiteNumber(first.availableIncomingBitrate),
      available_outgoing_bitrate_bps: finiteNumber(first.availableOutgoingBitrate),
    };
  } catch (error) {
    console.warn('[WebRTC][server][analytics] transport.getStats failed', {
      transportId: transport?.id,
      error,
    });
    return {};
  }
};

const mapRtpStats = (stats: any[]) => stats.slice(0, 8).map((stat) => ({
  ssrc: finiteNumber(stat?.ssrc),
  rid: stringOrNull(stat?.rid, 64),
  kind: stringOrNull(stat?.kind, 16),
  mime_type: stringOrNull(stat?.mimeType, 64),
  bitrate_kbps: Math.round(nonNegativeNumber(stat?.bitrate) / 10) / 100,
  packet_count: nonNegativeNumber(stat?.packetCount),
  byte_count: nonNegativeNumber(stat?.byteCount),
  packets_lost: nonNegativeNumber(stat?.packetsLost),
  fraction_lost: nonNegativeNumber(stat?.fractionLost),
  jitter: finiteNumber(stat?.jitter),
  round_trip_time: finiteNumber(stat?.roundTripTime),
  score: finiteNumber(stat?.score),
}));

const buildAnonymousId = (channelId: string, userId: string): string => {
  return crypto.createHash('sha256').update(`${channelId}:${userId}`).digest('hex').slice(0, 10);
};

export async function buildVoiceRoomAnalytics(channelId: string, room: Room): Promise<VoiceRoomAnalytics> {
  const now = Date.now();
  const producerSourceById = new Map<string, string | null>();
  for (const peer of room.peers.values()) {
    for (const producer of peer.producers.values()) {
      const source = (producer.appData as { source?: unknown } | undefined)?.source;
      producerSourceById.set(producer.id, typeof source === 'string' ? source : null);
    }
  }

  const participants: RoomAnalyticsParticipant[] = [];
  for (const [peerId, peer] of room.peers.entries()) {
    const serverTransports: ServerTransportAnalytics[] = [];
    for (const [transportId, transport] of peer.transports.entries()) {
      const tuple = transport.iceSelectedTuple;
      const serverStats = await getTransportServerStats(transport);
      serverTransports.push({
        transport_id: transportId,
        direction: peer.transportDirections.get(transportId) ?? null,
        ice_state: transport.iceState,
        dtls_state: transport.dtlsState,
        selected_tuple: tuple ? {
          local_ip: anonymizeIpAddress(tuple.localIp ?? tuple.localAddress),
          local_port: finiteNumber(tuple.localPort),
          remote_ip: anonymizeIpAddress(tuple.remoteIp),
          remote_port: finiteNumber(tuple.remotePort),
          protocol: stringOrNull(tuple.protocol, 16),
        } : null,
        bytes_received: 0,
        recv_bitrate_kbps: 0,
        bytes_sent: 0,
        send_bitrate_kbps: 0,
        rtp_bytes_received: 0,
        rtp_recv_bitrate_kbps: 0,
        rtp_bytes_sent: 0,
        rtp_send_bitrate_kbps: 0,
        available_incoming_bitrate_bps: null,
        available_outgoing_bitrate_bps: null,
        ...serverStats,
      });
    }

    const producers: ServerProducerAnalytics[] = [];
    for (const producer of peer.producers.values()) {
      let producerStats: any[] = [];
      try {
        producerStats = await producer.getStats();
      } catch (error) {
        console.warn('[WebRTC][server][analytics] producer.getStats failed', { producerId: producer.id, error });
      }
      const source = (producer.appData as { source?: unknown } | undefined)?.source;
      producers.push({
        producer_id: producer.id,
        kind: producer.kind,
        source: typeof source === 'string' ? source : null,
        paused: producer.paused,
        score: producer.score,
        stats: mapRtpStats(producerStats),
      });
    }

    const consumers: ServerConsumerAnalytics[] = [];
    for (const consumer of peer.consumers.values()) {
      let consumerStats: any[] = [];
      try {
        consumerStats = await consumer.getStats();
      } catch (error) {
        console.warn('[WebRTC][server][analytics] consumer.getStats failed', { consumerId: consumer.id, error });
      }
      consumers.push({
        consumer_id: consumer.id,
        producer_id: consumer.producerId,
        kind: consumer.kind,
        source: producerSourceById.get(consumer.producerId) ?? null,
        paused: consumer.paused,
        producer_paused: consumer.producerPaused,
        stats: mapRtpStats(consumerStats),
      });
    }

    const stored = getVoiceClientStats(channelId, peerId);
    const reportAge = stored ? now - stored.receivedAt : null;
    participants.push({
      anonymous_id: buildAnonymousId(channelId, peerId),
      connection_ip: anonymizeIpAddress(connectionManager.getUserIp(peerId)),
      client_report_age_ms: reportAge,
      client_report_stale: reportAge === null ? true : reportAge > 8000,
      client: stored?.data ?? null,
      server: {
        transports: serverTransports,
        producers,
        consumers,
      },
    });
  }

  participants.sort((left, right) => left.anonymous_id.localeCompare(right.anonymous_id));

  const summary: VoiceRoomAnalytics['summary'] = {
    participants: participants.length,
    clients_reporting: 0,
    relayed_participants: 0,
    direct_participants: 0,
    total_out_bitrate_kbps: 0,
    total_in_bitrate_kbps: 0,
    avg_ping_ms: null,
    server_ice_states: {},
    server_dtls_states: {},
    client_connection_states: {},
    total_producers: 0,
    total_consumers: 0,
    audio_streams: 0,
    video_streams: 0,
  };
  const pingSamples: number[] = [];

  for (const participant of participants) {
    if (participant.client) {
      summary.clients_reporting += 1;
      let usesRelay = false;
      let usesDirect = false;
      for (const transport of participant.client.transports) {
        summary.total_out_bitrate_kbps += transport.out_bitrate_kbps;
        summary.total_in_bitrate_kbps += transport.in_bitrate_kbps;
        incrementCount(summary.client_connection_states, transport.connection_state);
        const pair = transport.selected_candidate_pair;
        if (pair?.current_round_trip_time_ms !== null && pair?.current_round_trip_time_ms !== undefined) {
          pingSamples.push(pair.current_round_trip_time_ms);
        }
        const localType = pair?.local_candidate?.candidate_type?.toLowerCase();
        if (localType === 'relay') {
          usesRelay = true;
        } else if (localType) {
          usesDirect = true;
        }
        for (const stream of transport.streams) {
          if (stream.kind === 'audio') {
            summary.audio_streams += 1;
          } else if (stream.kind === 'video') {
            summary.video_streams += 1;
          }
        }
      }
      if (usesRelay) {
        summary.relayed_participants += 1;
      } else if (usesDirect) {
        summary.direct_participants += 1;
      }
    }

    summary.total_producers += participant.server.producers.length;
    summary.total_consumers += participant.server.consumers.length;
    for (const transport of participant.server.transports) {
      incrementCount(summary.server_ice_states, transport.ice_state);
      incrementCount(summary.server_dtls_states, transport.dtls_state);
    }
  }

  summary.total_out_bitrate_kbps = Math.round(summary.total_out_bitrate_kbps * 100) / 100;
  summary.total_in_bitrate_kbps = Math.round(summary.total_in_bitrate_kbps * 100) / 100;
  if (pingSamples.length > 0) {
    const average = pingSamples.reduce((sum, value) => sum + value, 0) / pingSamples.length;
    summary.avg_ping_ms = Math.round(average * 100) / 100;
  }

  return {
    channel_id: channelId,
    generated_at: now,
    call_started_at: room.callStartedAt ?? null,
    summary,
    participants,
  };
}
