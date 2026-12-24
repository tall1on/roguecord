import { watch, type Ref } from 'vue';

type CancellableSocketWait<T> = Promise<T> & {
  cancel: (reason?: unknown) => void;
};

type SocketWaitContext = {
  ws: Ref<WebSocket | null>;
  send: (type: string, payload?: any) => boolean;
  addMessageListener: (listener: (message: any) => void) => void;
  removeMessageListener: (listener: (message: any) => void) => void;
};

/** Waiting for the answer of the server to something that was sent. */
export const createSocketWait = ({ ws, send, addMessageListener, removeMessageListener }: SocketWaitContext) => {
  const waitForSocketMessage = <T>(matcher: (message: any) => T | null, timeoutMs = 30000): CancellableSocketWait<T> => {
    let cancelWait: (reason?: unknown) => void = () => {};
    const promise = new Promise<T>((resolve, reject) => {
      let settled = false;
      let timeout: number | null = null;
      let listener: (message: any) => void = () => {};

      const cleanup = () => {
        if (timeout !== null) {
          window.clearTimeout(timeout);
          timeout = null;
        }
        stopWatching();
        removeMessageListener(listener);
      };

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      listener = (message: any) => {
        if (settled) return;
        let matched: T | null;
        try {
          matched = matcher(message);
        } catch (error) {
          fail(error);
          return;
        }
        if (settled) return;
        if (matched === null) return;
        settled = true;
        cleanup();
        resolve(matched);
      };

      timeout = window.setTimeout(() => {
        fail(new Error('The server did not answer in time'));
      }, timeoutMs);

      addMessageListener(listener);

      const stopWatching = watch(ws, () => fail(new Error('Connection lost')), { flush: 'sync' });

      cancelWait = (reason?: unknown) => {
        const error = reason instanceof Error
          ? reason
          : new Error(typeof reason === 'string' ? reason : 'Cancelled');
        fail(error);
      };
    });
    return Object.assign(promise, { cancel: (reason?: unknown) => cancelWait(reason) });
  };

  const failSocketWait = async <T>(promise: CancellableSocketWait<T>, error: Error): Promise<never> => {
    promise.cancel(error);
    try {
      await promise;
    } catch {
      // The cancelled wait rejects; surface the connection failure to the caller instead.
    }
    throw error;
  };

  /**
   * Sends a message and resolves with what `matcher` makes of the answer; it returns null for messages that are
   * something else. Any error of the server rejects, because errors do not say what they belong to.
   */
  const request = async <T>(type: string, payload: any, matcher: (message: any) => T | null, timeoutMs = 10_000): Promise<T> => {
    const answer = waitForSocketMessage((message) => {
      if (message?.type === 'error') throw new Error(message.payload?.message || 'The server could not do that');
      return matcher(message);
    }, timeoutMs);
    if (!send(type, payload)) return failSocketWait(answer, new Error('Not connected'));
    return answer;
  };

  return { waitForSocketMessage, failSocketWait, request };
};

export type SocketWait = ReturnType<typeof createSocketWait>;
