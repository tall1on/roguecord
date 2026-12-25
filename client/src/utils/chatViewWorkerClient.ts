import type { CalendarEvent } from './calendarFile'
import type {
  ChatViewEntry,
  ChatViewMemberListView,
  ChatViewMembersInput,
  ChatViewMessagesInput
} from './chatViewCore'
import type {
  ChatViewWorkerInboundMessage,
  ChatViewWorkerOutboundMessage,
  ChatViewWorkerResult
} from '../workers/chatViewWorker'

type PendingChatViewRequest = {
  resolve: (result: ChatViewWorkerResult) => void
  reject: (reason: unknown) => void
}

let chatViewWorker: Worker | null = null
let chatViewWorkerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingChatViewRequest>()

export const isChatViewWorkerAvailable = (): boolean => {
  return !chatViewWorkerUnavailable && typeof Worker !== 'undefined'
}

const rejectAllPendingRequests = (reason: Error) => {
  const pending = Array.from(pendingRequests.values())
  pendingRequests.clear()
  for (const request of pending) {
    request.reject(reason)
  }
}

const detachWorker = () => {
  const currentWorker = chatViewWorker
  chatViewWorker = null
  if (!currentWorker) return
  currentWorker.removeEventListener('message', handleWorkerMessage as EventListener)
  currentWorker.removeEventListener('error', handleWorkerFailure)
  currentWorker.removeEventListener('messageerror', handleWorkerFailure)
  try { currentWorker.terminate() } catch (_error) {}
}

const handleWorkerFailure = (event?: Event) => {
  event?.preventDefault()
  chatViewWorkerUnavailable = true
  rejectAllPendingRequests(new Error('Chat view worker failed'))
  detachWorker()
}

const handleWorkerMessage = (event: MessageEvent<ChatViewWorkerOutboundMessage>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.requestId !== 'number') return

  const pending = pendingRequests.get(message.requestId)
  if (!pending) return
  pendingRequests.delete(message.requestId)

  if (message.type === 'result') {
    pending.resolve(message.result)
    return
  }

  pending.reject(new Error(message.message || 'Chat view worker request failed'))
}

const ensureChatViewWorker = (): Worker | null => {
  if (chatViewWorkerUnavailable) return null
  if (chatViewWorker) return chatViewWorker
  if (typeof Worker === 'undefined') {
    chatViewWorkerUnavailable = true
    return null
  }

  try {
    const worker = new Worker(new URL('../workers/chatViewWorker.ts', import.meta.url), {
      type: 'module',
      name: 'chat-view'
    })
    worker.addEventListener('message', handleWorkerMessage as EventListener)
    worker.addEventListener('error', handleWorkerFailure)
    worker.addEventListener('messageerror', handleWorkerFailure)
    chatViewWorker = worker
    return worker
  } catch (_error) {
    chatViewWorkerUnavailable = true
    return null
  }
}

const requestWorker = <TKind extends ChatViewWorkerResult['kind']>(
  expectedKind: TKind,
  buildRequest: (requestId: number) => ChatViewWorkerInboundMessage
): Promise<Extract<ChatViewWorkerResult, { kind: TKind }>> => {
  const worker = ensureChatViewWorker()
  if (!worker) {
    return Promise.reject(new Error('Chat view worker unavailable'))
  }

  const requestId = nextRequestId
  nextRequestId += 1

  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.kind !== expectedKind) {
          reject(new Error('Unexpected chat view worker response'))
          return
        }
        resolve(result as Extract<ChatViewWorkerResult, { kind: TKind }>)
      },
      reject
    })

    try {
      worker.postMessage(buildRequest(requestId))
    } catch (error) {
      pendingRequests.delete(requestId)
      reject(error)
    }
  })
}

export const computeMessagesViewInWorker = async (input: ChatViewMessagesInput): Promise<ChatViewEntry[]> => {
  const result = await requestWorker('messages', (requestId) => ({
    type: 'messages',
    requestId,
    input
  }))
  if (!Array.isArray(result.entries)) {
    throw new Error('Invalid chat view worker messages response')
  }
  return result.entries
}

export const computeMembersViewInWorker = async (input: ChatViewMembersInput): Promise<ChatViewMemberListView> => {
  const result = await requestWorker('members', (requestId) => ({
    type: 'members',
    requestId,
    input
  }))
  if (!result.view || typeof result.view !== 'object') {
    throw new Error('Invalid chat view worker members response')
  }
  return result.view
}

/** Code as HTML with colours, or null for a language without them. */
export const highlightCodeInWorker = async (text: string, language: string): Promise<string | null> => {
  const { html } = await requestWorker('highlight', (requestId) => ({ type: 'highlight', requestId, text, language }))
  return html
}

/** An event as calendar file. */
export const createCalendarFileInWorker = async (event: CalendarEvent): Promise<string> => {
  const { text } = await requestWorker('calendar', (requestId) => ({ type: 'calendar', requestId, event }))
  return text
}
