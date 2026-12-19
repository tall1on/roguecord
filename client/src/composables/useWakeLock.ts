import { ref, type Ref } from 'vue';

type WakeLockSentinelLike = {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
};

const WAKE_LOCK_RETRY_MS = 5000;

const isWakeLockSupported = () =>
  typeof navigator !== 'undefined' && 'wakeLock' in navigator && typeof document !== 'undefined';

const isDocumentVisible = () =>
  typeof document !== 'undefined' && document.visibilityState === 'visible';

const scheduleTimer = (callback: () => void, delay: number) =>
  typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout(callback, delay)
    : globalThis.setTimeout(callback, delay);

const cancelTimer = (timer: ReturnType<typeof setTimeout>) => {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(timer);
  } else {
    globalThis.clearTimeout(timer);
  }
};

export function useWakeLock(): {
  isActive: Ref<boolean>;
  enable: () => void;
  disable: () => void;
} {
  const isActive = ref(false);
  let sentinel: WakeLockSentinelLike | null = null;
  let wanted = false;
  let listening = false;
  let pending = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      cancelTimer(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = () => {
    if (!wanted || !isWakeLockSupported() || !isDocumentVisible()) return;
    if (retryTimer !== null) return;
    retryTimer = scheduleTimer(() => {
      retryTimer = null;
      if (!wanted) return;
      void request();
    }, WAKE_LOCK_RETRY_MS);
  };

  const request = async () => {
    if (!wanted || !isWakeLockSupported()) return;
    if (sentinel && !sentinel.released) return;
    if (!isDocumentVisible()) return;
    if (pending) return;

    clearRetryTimer();
    pending = true;

    let acquired: WakeLockSentinelLike | null = null;
    try {
      acquired = (await (navigator as Navigator & {
        wakeLock: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      }).wakeLock.request('screen')) as WakeLockSentinelLike;
    } catch (_e) {
      pending = false;
      sentinel = null;
      isActive.value = false;
      scheduleRetry();
      return;
    }

    pending = false;

    if (!acquired || acquired.released || !wanted) {
      if (acquired && !acquired.released) {
        try {
          await acquired.release();
        } catch (_e) {
          // no-op
        }
      }
      if (wanted) scheduleRetry();
      return;
    }

    sentinel = acquired;
    isActive.value = true;

    const acquiredSentinel = acquired;
    try {
      acquiredSentinel.addEventListener('release', () => {
        if (sentinel !== acquiredSentinel) return;
        sentinel = null;
        isActive.value = false;
        if (wanted) scheduleRetry();
      });
    } catch (_e) {
      // no-op
    }
  };

  const release = async () => {
    const current = sentinel;
    sentinel = null;
    isActive.value = false;
    if (current && !current.released) {
      try {
        await current.release();
      } catch (_e) {
        // no-op
      }
    }
  };

  const handleVisibilityChange = () => {
    if (!wanted) return;
    if (isDocumentVisible()) {
      clearRetryTimer();
      void request();
    }
  };

  const enable = () => {
    wanted = true;
    if (!listening && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      listening = true;
    }
    if (sentinel && !sentinel.released) return;
    void request();
  };

  const disable = () => {
    wanted = false;
    clearRetryTimer();
    if (listening && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    listening = false;
    void release();
  };

  return { isActive, enable, disable };
}
