import emojiNamesUrl from '../assets/emojiNames.txt?url'
import { findEmojis, parseEmojiNames, type EmojiName } from '../utils/emojiSearch'

export type EmojiWorkerSearchRequest = {
  type: 'search'
  requestId: number
  query: string
  limit: number
}

export type EmojiWorkerInboundMessage = EmojiWorkerSearchRequest

export type EmojiWorkerResult = { type: 'search'; emojis: EmojiName[] }

export type EmojiWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: EmojiWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type DedicatedWorkerScope = {
  postMessage: (message: EmojiWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<EmojiWorkerInboundMessage>) => void) => void
  fetch: typeof fetch
}

const scope = self as unknown as DedicatedWorkerScope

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
