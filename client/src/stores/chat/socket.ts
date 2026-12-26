import { WS_MESSAGE_WORKER_THRESHOLD, type WsMessageNormalizationContext } from '../../utils/wsMessageCore';
import { parseWsMessageInWorker } from '../../utils/wsMessageWorkerClient';

const PING_INTERVAL_MS = 25000;
const PONG_TIMEOUT_MS = 20000;

/** A fast first try, then slower ones with some jitter, at most five seconds apart. */
export const reconnectDelay = (attempts: number) => Math.floor(Math.min(500 * Math.pow(1.5, attempts), 5000) + Math.random() * 200);

/** Notices when a connection is dead without being closed. */
export const createHeartbeat = () => {
  let pingInterval: number | undefined;
  let pongTimeout: number | null = null;

  const answered = () => {
    if (pongTimeout !== null) window.clearTimeout(pongTimeout);
    pongTimeout = null;
  };
  const stop = () => {
    window.clearInterval(pingInterval);
    answered();
  };
  const start = (socket: WebSocket) => {
    stop();
    pingInterval = window.setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN || pongTimeout !== null) return;
      socket.send(JSON.stringify({ type: 'ping', payload: {} }));

      let unsent = socket.bufferedAmount;
      const onTimeout = () => {
        pongTimeout = null;
        if (socket.readyState !== WebSocket.OPEN) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        // The ping waits behind an upload. As long as that moves, the connection works.
        if (socket.bufferedAmount > 0 && socket.bufferedAmount < unsent) {
          unsent = socket.bufferedAmount;
          pongTimeout = window.setTimeout(onTimeout, PONG_TIMEOUT_MS);
          return;
        }
        console.warn('WebSocket pong timeout, reconnecting...');
        socket.close();
      };
      pongTimeout = window.setTimeout(onTimeout, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  };

  return { start, stop, answered };
};

type IncomingContext = {
  getContext: () => WsMessageNormalizationContext;
  /** `normalized` when the worker already did it. */
  deliver: (message: any, normalized: boolean) => void;
};

/** Reads messages in their order, large ones in a worker. */
export const createIncoming = ({ getContext, deliver }: IncomingContext) => {
  const queue: string[] = [];
  let isDraining = false;
  let isOpen = true;

  const deliverSync = (raw: string) => {
    try {
      deliver(JSON.parse(raw), false);
    } catch (error) {
      console.error('Failed to parse WebSocket message:', error);
    }
  };

  const drain = async () => {
    try {
      while (isOpen && queue.length > 0) {
        const raw = queue.shift()!;
        if (raw.length < WS_MESSAGE_WORKER_THRESHOLD) {
          deliverSync(raw);
          continue;
        }
        let result: { message: any; normalized: boolean };
        try {
          result = await parseWsMessageInWorker(raw, getContext());
        } catch {
          if (isOpen) deliverSync(raw);
          continue;
        }
        if (!isOpen) return;
        try {
          deliver(result.message, result.normalized);
        } catch (error) {
          console.error('Could not handle a server message:', error);
        }
      }
    } finally {
      isDraining = false;
    }
  };

  const push = (raw: string) => {
    if (!isOpen) return;
    if (raw.length < WS_MESSAGE_WORKER_THRESHOLD && queue.length === 0 && !isDraining) return deliverSync(raw);
    queue.push(raw);
    if (!isDraining) {
      isDraining = true;
      void drain();
    }
  };

  /** Stops, and returns what was not read yet. */
  const close = () => {
    isOpen = false;
    return queue.splice(0);
  };

  return { push, close };
};
