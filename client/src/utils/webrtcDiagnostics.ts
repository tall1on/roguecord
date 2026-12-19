import {
  computeTransportAnalytics,
  maskIceServersForLog,
  statsToArray,
  summarizeNativePcConfiguration,
  type CollectedTransportAnalytics,
  type StatsPreviousSample,
  type StatsPreviousSamples,
  type TransportDebugContext,
  type TransportDebugState
} from './webrtcStatsCore';

export {
  computeTransportAnalytics,
  maskIceServersForLog,
  statsToArray,
  summarizeNativePcConfiguration
};
export type {
  CollectedTransportAnalytics,
  StatsPreviousSample,
  StatsPreviousSamples,
  TransportDebugContext,
  TransportDebugState
};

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

export const isWebrtcDebugEnabled = (): boolean => {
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
  const timestamp = Date.now();
  const debug = isWebrtcDebugEnabled();
  const debugState = transportDebugStates.get(transport);
  const nativePeerConnection = transport?._handler?._pc;

  return computeTransportAnalytics({
    direction,
    transportId: String(transport.id ?? ''),
    stats,
    timestamp,
    connectionState: debugState?.connectionState ?? nativePeerConnection?.connectionState ?? null,
    iceGatheringState: debugState?.iceGatheringState ?? nativePeerConnection?.iceGatheringState ?? null,
    iceConnectionState: nativePeerConnection?.iceConnectionState ?? null,
    nativePcConfiguration: debug ? summarizeNativePcConfiguration(nativePeerConnection) : null,
    previousSamples,
    debug,
  });
}
