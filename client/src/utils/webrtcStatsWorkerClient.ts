import type {
  WebrtcStatsWorkerCollectMessage,
  WebrtcStatsWorkerOutboundMessage
} from '../workers/webrtcStatsWorker';
import {
  statsToArray,
  summarizeNativePcConfiguration,
  type CollectedTransportAnalytics
} from './webrtcStatsCore';
import { isWebrtcDebugEnabled, transportDebugStates } from './webrtcDiagnostics';

type PendingRequest = {
  resolve: (result: CollectedTransportAnalytics) => void;
  reject: (reason: unknown) => void;
};

let worker: Worker | null = null;
let workerUnavailable = false;
let workerEpoch = 0;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

const rejectPendingRequests = (error: Error) => {
  for (const pending of pendingRequests.values()) {
    pending.reject(error);
  }
  pendingRequests.clear();
};

const handleWorkerMessage = (event: MessageEvent<WebrtcStatsWorkerOutboundMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (typeof message.id !== 'number') return;
  const pending = pendingRequests.get(message.id);
  if (!pending) return;
  pendingRequests.delete(message.id);
  if (message.type === 'result') {
    pending.resolve(message.result);
    return;
  }
  pending.reject(new Error(message.message || 'WebRTC stats worker request failed'));
};

const resetWorker = (message = 'WebRTC stats worker failed') => {
  workerEpoch += 1;
  const currentWorker = worker;
  worker = null;
  if (currentWorker) {
    currentWorker.removeEventListener('message', handleWorkerMessage);
    currentWorker.removeEventListener('error', handleWorkerFailure);
    currentWorker.removeEventListener('messageerror', handleWorkerFailure);
    try { currentWorker.terminate(); } catch (_error) { /* no-op */ }
  }
  rejectPendingRequests(new Error(message));
};

const handleWorkerFailure = () => {
  workerUnavailable = true;
  resetWorker();
};

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null;
  if (worker) return worker;
  if (typeof Worker === 'undefined') {
    workerUnavailable = true;
    return null;
  }
  try {
    const created = new Worker(new URL('../workers/webrtcStatsWorker.ts', import.meta.url), {
      type: 'module',
      name: 'webrtc-stats'
    });
    created.addEventListener('message', handleWorkerMessage);
    created.addEventListener('error', handleWorkerFailure);
    created.addEventListener('messageerror', handleWorkerFailure);
    worker = created;
    return created;
  } catch (_error) {
    workerUnavailable = true;
    return null;
  }
};

const sendWorkerRequest = (
  activeWorker: Worker,
  buildMessage: (id: number) => WebrtcStatsWorkerCollectMessage
): Promise<CollectedTransportAnalytics> => {
  const id = nextRequestId;
  nextRequestId += 1;
  return new Promise<CollectedTransportAnalytics>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    try {
      activeWorker.postMessage(buildMessage(id));
    } catch (error) {
      pendingRequests.delete(id);
      reject(error);
    }
  });
};

export async function collectTransportAnalyticsAsync(
  transport: any,
  direction: 'send' | 'recv'
): Promise<CollectedTransportAnalytics | null> {
  if (!transport) {
    return null;
  }
  const sessionEpoch = workerEpoch;
  const report = await transport.getStats();
  if (sessionEpoch !== workerEpoch) {
    return null;
  }
  const activeWorker = ensureWorker();
  if (!activeWorker) {
    throw new Error('WebRTC stats worker unavailable');
  }
  if (sessionEpoch !== workerEpoch) {
    return null;
  }
  const stats = statsToArray(report);
  const timestamp = Date.now();
  const debug = isWebrtcDebugEnabled();
  const debugState = transportDebugStates.get(transport);
  const nativePeerConnection = transport?._handler?._pc;
  const request: Omit<WebrtcStatsWorkerCollectMessage, 'id'> = {
    direction,
    transportId: String(transport.id ?? ''),
    stats,
    timestamp,
    connectionState: debugState?.connectionState ?? nativePeerConnection?.connectionState ?? null,
    iceGatheringState: debugState?.iceGatheringState ?? nativePeerConnection?.iceGatheringState ?? null,
    debug,
    iceConnectionState: nativePeerConnection?.iceConnectionState ?? null,
    nativePcConfiguration: debug ? summarizeNativePcConfiguration(nativePeerConnection) : null
  };
  return sendWorkerRequest(activeWorker, (id) => ({ id, ...request }));
}

export function resetTransportAnalyticsWorker(): void {
  workerEpoch += 1;
  rejectPendingRequests(new Error('WebRTC stats worker reset'));
  if (!worker) return;
  try {
    worker.postMessage({ type: 'reset' });
  } catch (_error) {
    handleWorkerFailure();
  }
}
