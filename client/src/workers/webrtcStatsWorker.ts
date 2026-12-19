import {
  computeTransportAnalytics,
  type CollectedTransportAnalytics,
  type NativePcConfigurationSummary,
  type StatsPreviousSamples
} from '../utils/webrtcStatsCore';

export type WebrtcStatsWorkerCollectMessage = {
  id: number;
  direction: 'send' | 'recv';
  transportId: string;
  stats: any[];
  timestamp: number;
  connectionState: string | null;
  iceGatheringState: string | null;
  debug: boolean;
  iceConnectionState?: string | null;
  nativePcConfiguration?: NativePcConfigurationSummary | null;
};

export type WebrtcStatsWorkerResetMessage = {
  type: 'reset';
};

export type WebrtcStatsWorkerInboundMessage =
  | WebrtcStatsWorkerCollectMessage
  | WebrtcStatsWorkerResetMessage;

export type WebrtcStatsWorkerOutboundMessage =
  | { type: 'result'; id: number; result: CollectedTransportAnalytics }
  | { type: 'error'; id: number; message: string };

type DedicatedWorkerScope = {
  postMessage: (message: WebrtcStatsWorkerOutboundMessage) => void;
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<WebrtcStatsWorkerInboundMessage>) => void
  ) => void;
};

const scope = self as unknown as DedicatedWorkerScope;
const previousSamples: StatsPreviousSamples = new Map();

const handleMessage = (message: WebrtcStatsWorkerInboundMessage) => {
  if ((message as WebrtcStatsWorkerResetMessage).type === 'reset') {
    previousSamples.clear();
    return;
  }
  const request = message as WebrtcStatsWorkerCollectMessage;
  if (typeof request.id !== 'number') return;
  try {
    const result = computeTransportAnalytics({
      direction: request.direction,
      transportId: String(request.transportId ?? ''),
      stats: request.stats,
      timestamp: request.timestamp,
      connectionState: request.connectionState ?? null,
      iceGatheringState: request.iceGatheringState ?? null,
      iceConnectionState: request.iceConnectionState ?? null,
      nativePcConfiguration: request.nativePcConfiguration ?? null,
      previousSamples,
      debug: request.debug === true,
    });
    scope.postMessage({ type: 'result', id: request.id, result });
  } catch (error) {
    scope.postMessage({
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};

scope.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  handleMessage(message);
});
