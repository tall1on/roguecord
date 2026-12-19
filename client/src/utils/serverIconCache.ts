import { imageBlobToDataUrl } from './imageWorkerClient';

const SERVER_ICON_CACHE_STORAGE_KEY = 'serverIconCache';
const MAX_SERVER_ICON_CACHE_ENTRIES = 100;
const SERVER_ICON_CACHE_MAX_SIDE = 128;

export interface CachedServerIconEntry {
  sourceUrl: string;
  dataUrl: string;
  updatedAt: number;
}

type ServerIconCacheRecord = Record<string, CachedServerIconEntry>;

const isBrowser = typeof window !== 'undefined';

const normalizeCacheableServerIconUrl = (sourceUrl: string) => {
  if (!isBrowser) {
    return sourceUrl;
  }

  try {
    const parsedUrl = new URL(sourceUrl, window.location.origin);
    if (parsedUrl.origin === window.location.origin) {
      return parsedUrl.toString();
    }

    const serverIconPathMatch = parsedUrl.pathname.match(/^\/server-icons\/.+/i);
    if (serverIconPathMatch) {
      return new URL(`${serverIconPathMatch[0]}${parsedUrl.search}`, window.location.origin).toString();
    }

    return sourceUrl;
  } catch {
    return sourceUrl;
  }
};

const readServerIconCache = (): ServerIconCacheRecord => {
  if (!isBrowser) {
    return {};
  }

  try {
    const raw = window.localStorage.getItem(SERVER_ICON_CACHE_STORAGE_KEY);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw) as ServerIconCacheRecord;
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }

    return parsed;
  } catch {
    return {};
  }
};

const writeServerIconCache = (cache: ServerIconCacheRecord) => {
  if (!isBrowser) {
    return;
  }

  try {
    window.localStorage.setItem(SERVER_ICON_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota and serialization errors.
  }
};

const pruneServerIconCache = (cache: ServerIconCacheRecord) => {
  const entries = Object.entries(cache);
  if (entries.length <= MAX_SERVER_ICON_CACHE_ENTRIES) {
    return cache;
  }

  const nextCache = { ...cache };
  entries
    .sort(([, left], [, right]) => right.updatedAt - left.updatedAt)
    .slice(MAX_SERVER_ICON_CACHE_ENTRIES)
    .forEach(([key]) => {
      delete nextCache[key];
    });

  return nextCache;
};

type PendingServerIconCache = {
  normalizedSourceUrl: string;
  promise: Promise<CachedServerIconEntry | null>;
  invalidated: boolean;
};

const inFlightServerIconCaches = new Map<string, PendingServerIconCache>();

const cleanupInFlightServerIconCache = (connectionId: string, pending: PendingServerIconCache) => {
  if (inFlightServerIconCaches.get(connectionId) === pending) {
    inFlightServerIconCaches.delete(connectionId);
  }
};

const invalidateInFlightServerIconCache = (connectionId: string, pending?: PendingServerIconCache) => {
  if (pending) {
    pending.invalidated = true;
  }
  if (!pending || inFlightServerIconCaches.get(connectionId) === pending) {
    inFlightServerIconCaches.delete(connectionId);
  }
};

const isCurrentInFlightServerIconCache = (connectionId: string, pending: PendingServerIconCache) =>
  !pending.invalidated && inFlightServerIconCaches.get(connectionId) === pending;

export const getCachedServerIcon = (connectionId: string | null | undefined) => {
  if (!connectionId) {
    return null;
  }

  const cache = readServerIconCache();
  return cache[connectionId] || null;
};

const fetchAndCacheServerIcon = async (
  connectionId: string,
  normalizedSourceUrl: string,
  pending: PendingServerIconCache
) => {
  try {
    const response = await fetch(normalizedSourceUrl, {
      cache: 'force-cache',
      mode: 'same-origin'
    });

    if (!response.ok) {
      throw new Error(`Server icon request failed with status ${response.status}`);
    }

    const dataUrl = await imageBlobToDataUrl(await response.blob(), {
      maxSide: SERVER_ICON_CACHE_MAX_SIDE
    });
    if (!isCurrentInFlightServerIconCache(connectionId, pending)) {
      return null;
    }

    const nextEntry: CachedServerIconEntry = {
      sourceUrl: normalizedSourceUrl,
      dataUrl,
      updatedAt: Date.now()
    };

    const cache = readServerIconCache();
    cache[connectionId] = nextEntry;
    writeServerIconCache(pruneServerIconCache(cache));
    return nextEntry;
  } catch {
    if (!isCurrentInFlightServerIconCache(connectionId, pending)) {
      return null;
    }
    return getCachedServerIcon(connectionId);
  }
};

export const cacheServerIcon = async (connectionId: string | null | undefined, sourceUrl: string | null | undefined) => {
  if (!connectionId) {
    return null;
  }

  if (!sourceUrl || /^data:/i.test(sourceUrl)) {
    invalidateInFlightServerIconCache(connectionId, inFlightServerIconCaches.get(connectionId));
    return null;
  }

  const normalizedSourceUrl = normalizeCacheableServerIconUrl(sourceUrl);
  const existing = inFlightServerIconCaches.get(connectionId);
  if (existing && !existing.invalidated && existing.normalizedSourceUrl === normalizedSourceUrl) {
    return existing.promise;
  }
  if (existing) {
    invalidateInFlightServerIconCache(connectionId, existing);
  }

  const pending: PendingServerIconCache = {
    normalizedSourceUrl,
    promise: Promise.resolve(null),
    invalidated: false
  };
  inFlightServerIconCaches.set(connectionId, pending);
  pending.promise = fetchAndCacheServerIcon(connectionId, normalizedSourceUrl, pending).finally(() => {
    cleanupInFlightServerIconCache(connectionId, pending);
  });
  return pending.promise;
};

export const removeCachedServerIcon = (connectionId: string | null | undefined) => {
  if (!connectionId) {
    return;
  }

  invalidateInFlightServerIconCache(connectionId, inFlightServerIconCaches.get(connectionId));

  const cache = readServerIconCache();
  if (!cache[connectionId]) {
    return;
  }

  delete cache[connectionId];
  writeServerIconCache(cache);
};
