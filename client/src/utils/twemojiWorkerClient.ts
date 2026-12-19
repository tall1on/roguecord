import type {
  TwemojiWorkerParseOptions,
  TwemojiWorkerRequest,
  TwemojiWorkerResponse
} from '../workers/twemojiWorker'

type PendingRequest = {
  resolve: (html: string) => void
  reject: (reason: unknown) => void
}

const TWEMOJI_CACHE_LIMIT = 2000

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()
const parseCache = new Map<string, string>()
const inFlightRequests = new Map<string, Promise<string>>()

const getCacheKey = (text: string, options: TwemojiWorkerParseOptions): string => {
  return JSON.stringify([text, options.base, options.className, options.folder, options.ext])
}

const readCachedHtml = (key: string): string | undefined => {
  const cached = parseCache.get(key)
  if (cached === undefined) {
    return undefined
  }

  parseCache.delete(key)
  parseCache.set(key, cached)
  return cached
}

const writeCachedHtml = (key: string, html: string): void => {
  if (parseCache.has(key)) {
    parseCache.delete(key)
  }

  parseCache.set(key, html)

  while (parseCache.size > TWEMOJI_CACHE_LIMIT) {
    const oldestKey = parseCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    parseCache.delete(oldestKey)
  }
}

const handleWorkerMessage = (event: MessageEvent<TwemojiWorkerResponse>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.id !== 'number') return

  const pending = pendingRequests.get(message.id)
  if (!pending) return
  pendingRequests.delete(message.id)

  if ('html' in message && typeof message.html === 'string') {
    pending.resolve(message.html)
    return
  }

  const errorMessage = 'error' in message && typeof message.error === 'string'
    ? message.error
    : 'Twemoji worker request failed'
  pending.reject(new Error(errorMessage || 'Twemoji worker request failed'))
}

const resetWorker = (reason: string) => {
  const currentWorker = worker
  worker = null
  if (currentWorker) {
    currentWorker.removeEventListener('message', handleWorkerMessage as EventListener)
    currentWorker.removeEventListener('error', handleWorkerFailure)
    currentWorker.removeEventListener('messageerror', handleWorkerFailure)
    try { currentWorker.terminate() } catch (_error) { /* no-op */ }
  }

  const error = new Error(reason)
  for (const pending of pendingRequests.values()) {
    pending.reject(error)
  }
  pendingRequests.clear()
}

const handleWorkerFailure = (event?: Event) => {
  event?.preventDefault?.()
  workerUnavailable = true
  resetWorker('Twemoji worker failed')
}

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null
  if (worker) return worker
  if (typeof Worker === 'undefined') {
    workerUnavailable = true
    return null
  }

  try {
    const created = new Worker(new URL('../workers/twemojiWorker.ts', import.meta.url), {
      type: 'module',
      name: 'twemoji'
    })
    created.addEventListener('message', handleWorkerMessage as EventListener)
    created.addEventListener('error', handleWorkerFailure)
    created.addEventListener('messageerror', handleWorkerFailure)
    worker = created
    return created
  } catch (_error) {
    workerUnavailable = true
    return null
  }
}

const requestWorker = (text: string, options: TwemojiWorkerParseOptions): Promise<string> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) {
    return Promise.reject(new Error('Twemoji worker unavailable'))
  }

  const id = nextRequestId
  nextRequestId += 1
  return new Promise<string>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject })
    const message: TwemojiWorkerRequest = {
      id,
      text,
      options: {
        base: options.base,
        className: options.className,
        folder: options.folder,
        ext: options.ext
      }
    }

    try {
      activeWorker.postMessage(message)
    } catch (error) {
      pendingRequests.delete(id)
      reject(error)
    }
  })
}

export const parseTwemojiTextAsync = async (
  text: string,
  options: TwemojiWorkerParseOptions
): Promise<string | null> => {
  const cacheKey = getCacheKey(text, options)
  const cached = readCachedHtml(cacheKey)
  if (cached !== undefined) {
    return cached
  }

  const inFlight = inFlightRequests.get(cacheKey)
  if (inFlight) {
    try {
      return await inFlight
    } catch (_error) {
      return null
    }
  }

  const request = requestWorker(text, options)
  inFlightRequests.set(cacheKey, request)

  try {
    const html = await request
    writeCachedHtml(cacheKey, html)
    return html
  } catch (_error) {
    return null
  } finally {
    if (inFlightRequests.get(cacheKey) === request) {
      inFlightRequests.delete(cacheKey)
    }
  }
}
