import emojiNamesUrl from '../assets/emojiNames.txt?url'
import { findEmojis, parseEmojiNames, type EmojiName } from '../utils/emojiSearch'

const EMOJI_WORKER_MANIFEST_PATH = '/svg/index.json'
const EMOJI_WORKER_FILENAME_PATTERN = /^[0-9a-f-]+\.svg$/i
const EMOJI_WORKER_CACHE_VERSION = 1

export type EmojiWorkerPrepareUrlsRequest = {
  type: 'prepareUrls'
  requestId: number
  prewarmedUrls: string[]
}

export type EmojiWorkerSerializeCacheRequest = {
  type: 'serializeCache'
  requestId: number
  urls: string[]
  maxEntries: number
}

export type EmojiWorkerSearchRequest = {
  type: 'search'
  requestId: number
  query: string
  limit: number
}

export type EmojiWorkerInboundMessage =
  | EmojiWorkerPrepareUrlsRequest
  | EmojiWorkerSerializeCacheRequest
  | EmojiWorkerSearchRequest

export type EmojiWorkerResult =
  | { type: 'prepareUrls'; urls: string[] }
  | { type: 'serializeCache'; serialized: string }
  | { type: 'search'; emojis: EmojiName[] }

export type EmojiWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: EmojiWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type EmojiPrewarmCacheRecord = {
  version: number
  urls: string[]
}

type DedicatedWorkerScope = {
  postMessage: (message: EmojiWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<EmojiWorkerInboundMessage>) => void) => void
  fetch: typeof fetch
}

const scope = self as unknown as DedicatedWorkerScope

const isValidEmojiFilename = (value: unknown): value is string => {
  return typeof value === 'string' && EMOJI_WORKER_FILENAME_PATTERN.test(value)
}

const prepareUrls = async (prewarmedUrls: unknown): Promise<string[]> => {
  const response = await scope.fetch(EMOJI_WORKER_MANIFEST_PATH, {
    cache: 'force-cache'
  })

  if (!response.ok) {
    return []
  }

  const manifest = await response.json() as unknown
  const prewarmed = new Set<string>()
  if (Array.isArray(prewarmedUrls)) {
    for (const url of prewarmedUrls) {
      if (typeof url === 'string') {
        prewarmed.add(url)
      }
    }
  }

  if (!Array.isArray(manifest)) {
    return []
  }

  return manifest
    .filter(isValidEmojiFilename)
    .map((filename) => `/svg/${filename}`)
    .filter((url) => !prewarmed.has(url))
    .sort((left, right) => left.localeCompare(right))
}

const serializeCache = (urls: unknown, maxEntries: unknown): string => {
  const sortedUrls = Array.isArray(urls)
    ? urls.filter((url): url is string => typeof url === 'string').sort()
    : []
  const limit = typeof maxEntries === 'number' && Number.isFinite(maxEntries)
    ? Math.max(0, Math.floor(maxEntries))
    : 0
  const serializedUrls = limit > 0 ? sortedUrls.slice(-limit) : []
  const payload: EmojiPrewarmCacheRecord = {
    version: EMOJI_WORKER_CACHE_VERSION,
    urls: serializedUrls
  }

  return JSON.stringify(payload)
}

let emojiNames: Promise<EmojiName[]> | null = null

const loadEmojiNames = (): Promise<EmojiName[]> => {
  emojiNames ??= scope.fetch(emojiNamesUrl).then(async (response) => {
    if (!response.ok) throw new Error('Could not load the names of the emojis')
    return parseEmojiNames(await response.text())
  }).catch((error) => {
    emojiNames = null
    throw error
  })
  return emojiNames
}

const handleMessage = async (message: EmojiWorkerInboundMessage) => {
  try {
    if (message.type === 'prepareUrls') {
      const urls = await prepareUrls(message.prewarmedUrls)
      scope.postMessage({
        type: 'result',
        requestId: message.requestId,
        result: { type: 'prepareUrls', urls }
      })
      return
    }

    if (message.type === 'serializeCache') {
      const serialized = serializeCache(message.urls, message.maxEntries)
      scope.postMessage({
        type: 'result',
        requestId: message.requestId,
        result: { type: 'serializeCache', serialized }
      })
      return
    }

    if (message.type === 'search') {
      const emojis = findEmojis(await loadEmojiNames(), message.query, message.limit)
      scope.postMessage({
        type: 'result',
        requestId: message.requestId,
        result: { type: 'search', emojis }
      })
      return
    }

    throw new Error('Unsupported emoji worker request')
  } catch (error) {
    scope.postMessage({
      type: 'error',
      requestId: message.requestId,
      message: error instanceof Error ? error.message : String(error)
    })
  }
}

scope.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.requestId !== 'number') return
  void handleMessage(message)
})
