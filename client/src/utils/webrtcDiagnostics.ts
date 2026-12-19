export type TransportDebugContext = {
  channelId: string;
  direction: 'send' | 'recv';
};

export type TransportDebugState = {
  connectionState: string | null;
  iceGatheringState: string | null;
};

export type StatsPreviousSample = {
  bytesSent: number;
  bytesReceived: number;
  timestamp: number;
};

export type StatsPreviousSamples = Map<string, StatsPreviousSample>;

export const transportDebugStates = new WeakMap<object, TransportDebugState>();

const stringifyLogData = (data: unknown): string => {
  try {
    return JSON.stringify(data, (_key, value) => {
      if (value instanceof Error) {
        return { name: value.name, message: value.message, stack: value.stack };
      }
      return value;
    });
  } catch {
    return String(data);
  }
};

const isWebrtcDebugEnabled = (): boolean => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('roguecord.webrtcDebug') === '1';
  } catch {
    return false;
  }
};

export const webrtcLog = (scope: string, message: string, data?: unknown) => {
  if (!isWebrtcDebugEnabled()) return;
  const suffix = data === undefined ? '' : ` ${stringifyLogData(data)}`;
  console.info(`[WebRTC][client][${scope}] ${message}${suffix}`);
};

export const webrtcWarn = (scope: string, message: string, data?: unknown) => {
  const suffix = data === undefined ? '' : ` ${stringifyLogData(data)}`;
  console.warn(`[WebRTC][client][${scope}] ${message}${suffix}`);
};

export const webrtcError = (scope: string, message: string, data?: unknown) => {
  const suffix = data === undefined ? '' : ` ${stringifyLogData(data)}`;
  console.error(`[WebRTC][client][${scope}] ${message}${suffix}`);
};

export const maskIceServersForLog = (iceServers: unknown) => {
  if (!Array.isArray(iceServers)) {
    return [];
  }
  return iceServers.map((server: any) => ({
    urls: server?.urls ?? server?.url ?? null,
    username: server?.username ?? null,
    credentialPresent: Boolean(server?.credential),
    credentialLength: typeof server?.credential === 'string' ? server.credential.length : 0,
  }));
};

export const attachTransportDebugLogging = (transport: any, context: TransportDebugContext) => {
  const debugState: TransportDebugState = {
    connectionState: 'new',
    iceGatheringState: 'new',
  };
  transportDebugStates.set(transport, debugState);
  const scope = `${context.direction}Transport:${transport.id}`;
  const base = { channelId: context.channelId, transportId: transport.id };

  transport.on('connectionstatechange', (state: string) => {
    debugState.connectionState = state;
    webrtcLog(scope, 'connectionstatechange', { ...base, state });
  });

  transport.on('icegatheringstatechange', (state: string) => {
    debugState.iceGatheringState = state;
    webrtcLog(scope, 'icegatheringstatechange', { ...base, state });
  });

  transport.on('icecandidateerror', (event: any) => {
    webrtcWarn(scope, 'icecandidateerror', {
      ...base,
      errorCode: event?.errorCode ?? null,
      errorText: event?.errorText ?? null,
      url: event?.url ?? null,
      address: event?.address ?? null,
      port: event?.port ?? null,
      hostCandidate: event?.hostCandidate ?? null,
    });
  });

  webrtcLog(scope, 'debug listeners attached', {
    ...base,
    existingIceServers: maskIceServersForLog(transport?._handler?._pc?.getConfiguration?.()?.iceServers),
    existingIceTransportPolicy: transport?._handler?._pc?.getConfiguration?.()?.iceTransportPolicy ?? null,
  });
};

const statsToArray = (report: any): any[] => {
  if (Array.isArray(report)) {
    return report;
  }
  const list: any[] = [];
  if (report && typeof report.forEach === 'function') {
    report.forEach((stat: any) => list.push(stat));
  }
  return list;
};

const candidatePayload = (candidate: any) => {
  if (!candidate) {
    return null;
  }
  return {
    candidate_type: candidate.candidateType ?? null,
    protocol: candidate.protocol ?? null,
    address: candidate.address ?? null,
    port: typeof candidate.port === 'number' ? candidate.port : null,
    network_type: candidate.networkType ?? null,
    url: candidate.url ?? null,
    priority: typeof candidate.priority === 'number' ? candidate.priority : null,
  };
};

const roundMs = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.round(value * 1000 * 100) / 100;
};

const roundKbps = (value: number): number => Math.round(value * 100) / 100;

export type CollectedTransportAnalytics = {
  payload: {
    direction: 'send' | 'recv';
    transport_id: string;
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
    selected_candidate_pair: any;
    local_candidates: any[];
    remote_candidates: any[];
    streams: any[];
  };
  logSummary: any;
};

export async function collectTransportAnalytics(
  transport: any,
  direction: 'send' | 'recv',
  previousSamples: StatsPreviousSamples
): Promise<CollectedTransportAnalytics | null> {
  if (!transport) {
    return null;
  }
  const report = await transport.getStats();
  const stats = statsToArray(report);
  const statsById = new Map<string, any>();
  for (const stat of stats) {
    if (stat?.id) {
      statsById.set(stat.id, stat);
    }
  }
  const resolveById = (value: string | undefined | null) => (value ? statsById.get(value) ?? null : null);
  const timestamp = Date.now();

  const localCandidates = stats
    .filter((stat) => stat?.type === 'local-candidate')
    .slice(0, 20)
    .map(candidatePayload)
    .filter(Boolean);
  const remoteCandidates = stats
    .filter((stat) => stat?.type === 'remote-candidate')
    .slice(0, 20)
    .map(candidatePayload)
    .filter(Boolean);

  const transportStat = stats.find((stat) => stat?.type === 'transport') ?? null;
  const candidatePairs = stats.filter((stat) => stat?.type === 'candidate-pair');
  const selectedPair = candidatePairs.find((pair) => pair?.nominated && pair?.state === 'succeeded')
    ?? candidatePairs.find((pair) => pair?.id === transportStat?.selectedCandidatePairId)
    ?? candidatePairs.find((pair) => pair?.state === 'succeeded')
    ?? candidatePairs.find((pair) => pair?.state === 'in-progress')
    ?? null;

  const buildPairPayload = (pair: any) => {
    if (!pair) {
      return null;
    }
    const local = resolveById(pair.localCandidateId);
    const remote = resolveById(pair.remoteCandidateId);
    return {
      state: pair.state ?? null,
      nominated: Boolean(pair.nominated),
      protocol: local?.protocol ?? remote?.protocol ?? null,
      relay_protocol: pair.relayProtocol ?? null,
      current_round_trip_time_ms: roundMs(pair.currentRoundTripTime),
      available_outgoing_bitrate_bps: typeof pair.availableOutgoingBitrate === 'number' ? pair.availableOutgoingBitrate : null,
      available_incoming_bitrate_bps: typeof pair.availableIncomingBitrate === 'number' ? pair.availableIncomingBitrate : null,
      total_round_trip_time_ms: roundMs(pair.totalRoundTripTime),
      bytes_sent: pair.bytesSent ?? 0,
      bytes_received: pair.bytesReceived ?? 0,
      packets_sent: pair.packetsSent ?? 0,
      packets_received: pair.packetsReceived ?? 0,
      requests_sent: pair.requestsSent ?? 0,
      responses_received: pair.responsesReceived ?? 0,
      local_candidate: candidatePayload(local),
      remote_candidate: candidatePayload(remote),
    };
  };

  const streams: any[] = [];
  for (const stat of stats) {
    if (stat?.type !== 'outbound-rtp' && stat?.type !== 'inbound-rtp') {
      continue;
    }
    const isOutbound = stat.type === 'outbound-rtp';
    const kind = stat.kind ?? stat.mediaType ?? 'unknown';
    const codec = resolveById(stat.codecId);
    const bytes = isOutbound ? (stat.bytesSent ?? 0) : (stat.bytesReceived ?? 0);
    const packets = isOutbound ? (stat.packetsSent ?? 0) : (stat.packetsReceived ?? 0);
    const packetsLost = Math.max(0, stat.packetsLost ?? 0);
    const streamKey = `${direction}:${stat.id}`;
    const previous = previousSamples.get(streamKey);
    let bitrateKbps: number | null = null;
    if (previous && timestamp > previous.timestamp) {
      const elapsedSeconds = (timestamp - previous.timestamp) / 1000;
      const previousBytes = isOutbound ? previous.bytesSent : previous.bytesReceived;
      if (elapsedSeconds > 0 && bytes >= previousBytes) {
        bitrateKbps = roundKbps((bytes - previousBytes) * 8 / 1000 / elapsedSeconds);
      }
    }
    const packetsReceived = stat.packetsReceived ?? 0;
    streams.push({
      kind,
      direction: isOutbound ? 'outbound' : 'inbound',
      codec: codec?.mimeType ?? null,
      ssrc: typeof stat.ssrc === 'number' ? stat.ssrc : null,
      mid: stat.mid ?? null,
      rid: stat.rid ?? null,
      track_id: stat.trackIdentifier ?? null,
      bitrate_kbps: bitrateKbps,
      bytes,
      packets,
      packets_received: isOutbound ? null : (typeof stat.packetsReceived === 'number' ? stat.packetsReceived : null),
      packets_lost: isOutbound ? 0 : packetsLost,
      packets_lost_total: isOutbound ? null : (typeof stat.packetsLost === 'number' ? stat.packetsLost : null),
      receiver_estimated_max_bitrate_bps: typeof stat.receiverEstimatedMaxBitrate === 'number' ? stat.receiverEstimatedMaxBitrate : null,
      packet_loss_percent: !isOutbound && packetsReceived + packetsLost > 0
        ? Math.round((packetsLost / (packetsReceived + packetsLost)) * 10000) / 100
        : null,
      jitter_ms: roundMs(stat.jitter),
      audio_level: typeof stat.audioLevel === 'number' ? stat.audioLevel : null,
      total_audio_energy: typeof stat.totalAudioEnergy === 'number' ? stat.totalAudioEnergy : null,
      frame_width: stat.frameWidth ?? null,
      frame_height: stat.frameHeight ?? null,
      frames_per_second: typeof stat.framesPerSecond === 'number' ? stat.framesPerSecond : null,
      frames_dropped: stat.framesDropped ?? null,
      freeze_count: typeof stat.freezeCount === 'number' ? stat.freezeCount : null,
      total_freezes_duration_ms: typeof stat.totalFreezesDuration === 'number' ? Math.round(stat.totalFreezesDuration * 1000) : null,
      frames_encoded: stat.framesEncoded ?? null,
      frames_decoded: stat.framesDecoded ?? null,
      key_frames_encoded: stat.keyFramesEncoded ?? null,
      key_frames_decoded: stat.keyFramesDecoded ?? null,
      quality_limitation_reason: stat.qualityLimitationReason ?? null,
      nack_count: stat.nackCount ?? null,
      pli_count: stat.pliCount ?? null,
      fir_count: stat.firCount ?? null,
    });
  }

  const streamsBytesSent = streams
    .filter((stream) => stream.direction === 'outbound')
    .reduce((sum, stream) => sum + (stream.bytes ?? 0), 0);
  const streamsBytesReceived = streams
    .filter((stream) => stream.direction === 'inbound')
    .reduce((sum, stream) => sum + (stream.bytes ?? 0), 0);
  const bytesSent = typeof transportStat?.bytesSent === 'number' ? transportStat.bytesSent : streamsBytesSent;
  const bytesReceived = typeof transportStat?.bytesReceived === 'number' ? transportStat.bytesReceived : streamsBytesReceived;
  const packetsSent = streams
    .filter((stream) => stream.direction === 'outbound')
    .reduce((sum, stream) => sum + (stream.packets ?? 0), 0);
  const packetsReceived = streams
    .filter((stream) => stream.direction === 'inbound')
    .reduce((sum, stream) => sum + (stream.packets ?? 0), 0);

  const totalKey = `${direction}:total`;
  const previousTotal = previousSamples.get(totalKey);
  let outBitrateKbps = 0;
  let inBitrateKbps = 0;
  if (previousTotal && timestamp > previousTotal.timestamp) {
    const elapsedSeconds = (timestamp - previousTotal.timestamp) / 1000;
    if (elapsedSeconds > 0) {
      if (bytesSent >= previousTotal.bytesSent) {
        outBitrateKbps = roundKbps((bytesSent - previousTotal.bytesSent) * 8 / 1000 / elapsedSeconds);
      }
      if (bytesReceived >= previousTotal.bytesReceived) {
        inBitrateKbps = roundKbps((bytesReceived - previousTotal.bytesReceived) * 8 / 1000 / elapsedSeconds);
      }
    }
  }
  previousSamples.set(totalKey, { bytesSent, bytesReceived, timestamp });
  for (const stat of stats) {
    if (stat?.type === 'outbound-rtp' || stat?.type === 'inbound-rtp') {
      const isOutbound = stat.type === 'outbound-rtp';
      previousSamples.set(`${direction}:${stat.id}`, {
        bytesSent: isOutbound ? (stat.bytesSent ?? 0) : 0,
        bytesReceived: isOutbound ? 0 : (stat.bytesReceived ?? 0),
        timestamp,
      });
    }
  }

  const debugState = transportDebugStates.get(transport);
  const nativePeerConnection = transport?._handler?._pc;
  const selectedPairPayload = buildPairPayload(selectedPair);
  const candidatePairsForLog = candidatePairs.slice(0, 12).map((pair) => {
    const local = resolveById(pair.localCandidateId);
    const remote = resolveById(pair.remoteCandidateId);
    return {
      id: pair.id ?? null,
      state: pair.state ?? null,
      nominated: Boolean(pair.nominated),
      requestsSent: pair.requestsSent ?? 0,
      responsesReceived: pair.responsesReceived ?? 0,
      consentRequestsSent: pair.consentRequestsSent ?? 0,
      bytesSent: pair.bytesSent ?? 0,
      bytesReceived: pair.bytesReceived ?? 0,
      packetsSent: pair.packetsSent ?? 0,
      packetsReceived: pair.packetsReceived ?? 0,
      rttMs: roundMs(pair.currentRoundTripTime),
      local: local ? {
        type: local.candidateType ?? null,
        protocol: local.protocol ?? null,
        address: local.address ?? null,
        port: local.port ?? null,
        url: local.url ?? null,
      } : null,
      remote: remote ? {
        type: remote.candidateType ?? null,
        protocol: remote.protocol ?? null,
        address: remote.address ?? null,
        port: remote.port ?? null,
      } : null,
    };
  });
  const payload = {
    direction,
    transport_id: String(transport.id ?? ''),
    connection_state: debugState?.connectionState ?? nativePeerConnection?.connectionState ?? null,
    ice_connection_state: nativePeerConnection?.iceConnectionState ?? null,
    ice_gathering_state: debugState?.iceGatheringState ?? nativePeerConnection?.iceGatheringState ?? null,
    dtls_state: transportStat?.dtlsState ?? null,
    ice_state: transportStat?.iceState ?? null,
    out_bitrate_kbps: outBitrateKbps,
    in_bitrate_kbps: inBitrateKbps,
    bytes_sent: bytesSent,
    bytes_received: bytesReceived,
    packets_sent: packetsSent,
    packets_received: packetsReceived,
    selected_candidate_pair: selectedPairPayload,
    local_candidates: localCandidates,
    remote_candidates: remoteCandidates,
    streams,
  };

  const logSummary = {
    direction,
    transportId: payload.transport_id,
    connectionState: payload.connection_state,
    iceConnectionState: payload.ice_connection_state,
    iceGatheringState: payload.ice_gathering_state,
    nativePcConfiguration: nativePeerConnection?.getConfiguration ? {
      iceTransportPolicy: nativePeerConnection.getConfiguration().iceTransportPolicy ?? null,
      iceServers: maskIceServersForLog(nativePeerConnection.getConfiguration().iceServers),
    } : null,
    transportStats: transportStat ? {
      dtlsState: transportStat.dtlsState ?? null,
      iceState: transportStat.iceState ?? null,
      bytesSent: transportStat.bytesSent ?? null,
      bytesReceived: transportStat.bytesReceived ?? null,
      selectedCandidatePairId: transportStat.selectedCandidatePairId ?? null,
    } : null,
    bitrates: {
      outKbps: outBitrateKbps,
      inKbps: inBitrateKbps,
    },
    selectedPair: selectedPairPayload ? {
      id: selectedPair?.id ?? null,
      state: selectedPairPayload.state,
      nominated: selectedPairPayload.nominated,
      protocol: selectedPairPayload.protocol,
      relayProtocol: selectedPairPayload.relay_protocol,
      rttMs: selectedPairPayload.current_round_trip_time_ms,
      requestsSent: selectedPairPayload.requests_sent,
      responsesReceived: selectedPairPayload.responses_received,
      local: selectedPairPayload.local_candidate,
      remote: selectedPairPayload.remote_candidate,
    } : null,
    candidatePairCount: candidatePairs.length,
    candidatePairs: candidatePairsForLog,
    localCandidates,
    remoteCandidates,
    streams,
  };

  return { payload, logSummary };
}
