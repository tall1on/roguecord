import * as twemojiModule from 'twemoji'

export type TwemojiWorkerParseOptions = {
  base: string
  className: string
  folder: string
  ext: string
}

export type TwemojiWorkerRequest = {
  id: number
  text: string
  options: TwemojiWorkerParseOptions
}

export type TwemojiWorkerResponse =
  | { id: number; html: string }
  | { id: number; error: string }

type TwemojiParser = {
  parse(text: string, options?: TwemojiWorkerParseOptions): string
}

type DedicatedWorkerScope = {
  postMessage: (message: TwemojiWorkerResponse) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<TwemojiWorkerRequest>) => void) => void
}

const TWEMOJI_CACHE_LIMIT = 2000

const scope = self as unknown as DedicatedWorkerScope

const resolveTwemojiParser = (module: unknown): TwemojiParser | null => {
  if (module && typeof module === 'object') {
    const candidate = 'default' in module ? (module as { default?: unknown }).default : module
    if (candidate && typeof candidate === 'object' && typeof (candidate as { parse?: unknown }).parse === 'function') {
      return candidate as TwemojiParser
    }
  }

  return null
}

const twemoji = resolveTwemojiParser(twemojiModule)
const parseCache = new Map<string, string>()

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

const normalizeOptions = (options: unknown): TwemojiWorkerParseOptions => {
  if (!options || typeof options !== 'object') {
    throw new Error('Invalid twemoji options')
  }

  const candidate = options as Record<string, unknown>
  const { base, className, folder, ext } = candidate
  if (
    typeof base !== 'string' ||
    typeof className !== 'string' ||
    typeof folder !== 'string' ||
    typeof ext !== 'string'
  ) {
    throw new Error('Invalid twemoji options')
  }

  return { base, className, folder, ext }
}

const handleMessage = (message: TwemojiWorkerRequest): void => {
  try {
    if (typeof message.text !== 'string') {
      throw new Error('Invalid twemoji text')
    }

    const options = normalizeOptions(message.options)
    const cacheKey = getCacheKey(message.text, options)
    const cached = readCachedHtml(cacheKey)
    if (cached !== undefined) {
      scope.postMessage({ id: message.id, html: cached })
      return
    }

    if (!twemoji) {
      throw new Error('Twemoji parser unavailable')
    }

    const html = twemoji.parse(message.text, options)
    writeCachedHtml(cacheKey, html)
    scope.postMessage({ id: message.id, html })
  } catch (error) {
    scope.postMessage({
      id: message.id,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

scope.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.id !== 'number' || !Number.isFinite(message.id)) return
  handleMessage(message)
})
