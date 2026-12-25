import type {
  EmojiWorkerInboundMessage,
  EmojiWorkerOutboundMessage,
  EmojiWorkerResult
} from '../workers/emojiWorker'
import type { EmojiName } from './emojiSearch'

type PendingRequest = {
  resolve: (result: EmojiWorkerResult) => void
  reject: (reason: unknown) => void
}

type ResultType = EmojiWorkerResult['type']
type ResultFor<T extends ResultType> = Extract<EmojiWorkerResult, { type: T }>

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()

const handleWorkerMessage = (event: MessageEvent<EmojiWorkerOutboundMessage>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  const pending = pendingRequests.get(message.requestId)
  if (!pending) return

  pendingRequests.delete(message.requestId)
  if (message.type === 'result') {
    pending.resolve(message.result)
    return
  }
  pending.reject(new Error(message.message || 'Emoji worker request failed'))
}

const resetWorker = () => {
  const currentWorker = worker
  worker = null
  if (currentWorker) {
    currentWorker.removeEventListener('message', handleWorkerMessage)
    currentWorker.removeEventListener('error', handleWorkerFailure)
    currentWorker.removeEventListener('messageerror', handleWorkerFailure)
    try { currentWorker.terminate() } catch (_error) { /* no-op */ }
  }

  const error = new Error('Emoji worker failed')
  for (const pending of pendingRequests.values()) {
    pending.reject(error)
  }
  pendingRequests.clear()
}

const handleWorkerFailure = () => {
  workerUnavailable = true
  resetWorker()
}

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null
  if (worker) return worker
  if (typeof Worker === 'undefined') {
    workerUnavailable = true
    return null
  }

  try {
    const created = new Worker(new URL('../workers/emojiWorker.ts', import.meta.url), {
      type: 'module',
      name: 'emoji-worker'
    })
    created.addEventListener('message', handleWorkerMessage)
    created.addEventListener('error', handleWorkerFailure)
    created.addEventListener('messageerror', handleWorkerFailure)
    worker = created
    return created
  } catch (_error) {
    workerUnavailable = true
    return null
  }
}

const sendWorkerRequest = <T extends ResultType>(
  buildMessage: (requestId: number) => EmojiWorkerInboundMessage,
  expectedType: T
): Promise<ResultFor<T>> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) {
    return Promise.reject(new Error('Emoji worker unavailable'))
  }

  const requestId = nextRequestId
  nextRequestId += 1
  return new Promise<ResultFor<T>>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.type !== expectedType) {
          reject(new Error('Unexpected emoji worker response'))
          return
        }
        resolve(result as ResultFor<T>)
      },
      reject
    })
    try {
      activeWorker.postMessage(buildMessage(requestId))
    } catch (error) {
      pendingRequests.delete(requestId)
      reject(error)
    }
  })
}

export const prepareEmojiUrls = async (prewarmedUrls: readonly string[]): Promise<string[]> => {
  const result = await sendWorkerRequest(
    (requestId) => ({
      type: 'prepareUrls',
      requestId,
      prewarmedUrls: Array.from(prewarmedUrls)
    }),
    'prepareUrls'
  )
  return result.urls
}

export const serializeEmojiPrewarmCache = async (
  urls: readonly string[],
  maxEntries: number
): Promise<string> => {
  const result = await sendWorkerRequest(
    (requestId) => ({
      type: 'serializeCache',
      requestId,
      urls: Array.from(urls),
      maxEntries
    }),
    'serializeCache'
  )
  return result.serialized
}

/** Emojis whose names fit, the best first. */
export const searchEmojis = async (query: string, limit: number): Promise<EmojiName[]> => {
  const result = await sendWorkerRequest(
    (requestId) => ({ type: 'search', requestId, query, limit }),
    'search'
  )
  return result.emojis
}

export const isEmojiWorkerAvailable = (): boolean => !workerUnavailable && typeof Worker !== 'undefined'

export const disposeEmojiWorker = (): void => {
  resetWorker()
  workerUnavailable = false
}
