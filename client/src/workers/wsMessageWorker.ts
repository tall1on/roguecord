import {
  normalizeIncomingWsMessage,
  type WsMessageNormalizationContext
} from '../utils/wsMessageCore';

export type WsMessageWorkerInboundMessage = {
  type: 'parse';
  requestId: number;
  raw: string;
  context: WsMessageNormalizationContext;
};

export type WsMessageWorkerResult = {
  message: any;
  normalized: boolean;
};

export type WsMessageWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: WsMessageWorkerResult }
  | { type: 'error'; requestId: number; message: string };

type DedicatedWorkerScope = {
  postMessage: (message: WsMessageWorkerOutboundMessage) => void;
  addEventListener: (type: 'message', listener: (event: MessageEvent<WsMessageWorkerInboundMessage>) => void) => void;
};

const scope = self as unknown as DedicatedWorkerScope;

const handleRequest = (request: WsMessageWorkerInboundMessage) => {
  try {
    const parsed: unknown = JSON.parse(request.raw);
    let message = parsed;
    let normalized = false;

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result = normalizeIncomingWsMessage(parsed, request.context);
      message = result.message;
      normalized = result.normalized;
    }

    scope.postMessage({
      type: 'result',
      requestId: request.requestId,
      result: { message, normalized }
    });
  } catch (error) {
    scope.postMessage({
      type: 'error',
      requestId: request.requestId,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};

scope.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (typeof message.requestId !== 'number') return;
  if (message.type !== 'parse') return;
  handleRequest(message);
});
