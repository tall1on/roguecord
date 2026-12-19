import type { WsMessageNormalizationContext } from './wsMessageCore';
import type {
  WsMessageWorkerInboundMessage,
  WsMessageWorkerOutboundMessage,
  WsMessageWorkerResult
} from '../workers/wsMessageWorker';

type PendingRequest = {
  resolve: (result: WsMessageWorkerResult) => void;
  reject: (reason: unknown) => void;
};

let worker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

const handleWorkerMessage = (event: MessageEvent<WsMessageWorkerOutboundMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (typeof message.requestId !== 'number') return;

  const pending = pendingRequests.get(message.requestId);
  if (!pending) return;
  pendingRequests.delete(message.requestId);

  if (message.type === 'result') {
    if (!message.result || typeof message.result !== 'object' || typeof message.result.normalized !== 'boolean') {
      pending.reject(new Error('Invalid WS message worker response'));
      return;
    }
    pending.resolve(message.result);
    return;
  }

  pending.reject(new Error(message.message || 'WS message worker request failed'));
};

const resetWorker = () => {
  const currentWorker = worker;
  worker = null;
  if (currentWorker) {
    currentWorker.removeEventListener('message', handleWorkerMessage as EventListener);
    currentWorker.removeEventListener('error', handleWorkerFailure);
    currentWorker.removeEventListener('messageerror', handleWorkerFailure);
    try { currentWorker.terminate(); } catch (_error) { /* no-op */ }
  }

  const error = new Error('WS message worker failed');
  for (const pending of pendingRequests.values()) {
    pending.reject(error);
  }
  pendingRequests.clear();
};

const handleWorkerFailure = (event?: Event) => {
  if (event && typeof event.preventDefault === 'function') {
    event.preventDefault();
  }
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
    const created = new Worker(new URL('../workers/wsMessageWorker.ts', import.meta.url), {
      type: 'module',
      name: 'ws-message'
    });
    created.addEventListener('message', handleWorkerMessage as EventListener);
    created.addEventListener('error', handleWorkerFailure);
    created.addEventListener('messageerror', handleWorkerFailure);
    worker = created;
    return created;
  } catch (_error) {
    workerUnavailable = true;
    return null;
  }
};

export const parseWsMessageInWorker = (
  raw: string,
  context: WsMessageNormalizationContext
): Promise<WsMessageWorkerResult> => {
  const activeWorker = ensureWorker();
  if (!activeWorker) {
    return Promise.reject(new Error('WS message worker unavailable'));
  }

  const requestId = nextRequestId;
  nextRequestId += 1;

  return new Promise<WsMessageWorkerResult>((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    try {
      activeWorker.postMessage({
        type: 'parse',
        requestId,
        raw,
        context
      } satisfies WsMessageWorkerInboundMessage);
    } catch (error) {
      pendingRequests.delete(requestId);
      reject(error);
    }
  });
};
