import {
  buildMemberListView,
  buildMessageViewEntries,
  type ChatViewEntry,
  type ChatViewMemberListView,
  type ChatViewMembersInput,
  type ChatViewMessagesInput
} from '../utils/chatViewCore'
import { createCalendarFile, type CalendarEvent } from '../utils/calendarFile'
import { highlightCode } from '../utils/highlightCode'

export type ChatViewWorkerInboundMessage =
  | { type: 'messages'; requestId: number; input: ChatViewMessagesInput }
  | { type: 'members'; requestId: number; input: ChatViewMembersInput }
  | { type: 'highlight'; requestId: number; text: string; language: string }
  | { type: 'calendar'; requestId: number; event: CalendarEvent }

export type ChatViewWorkerResult =
  | { kind: 'messages'; entries: ChatViewEntry[] }
  | { kind: 'members'; view: ChatViewMemberListView }
  | { kind: 'highlight'; html: string | null }
  | { kind: 'calendar'; text: string }

export type ChatViewWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: ChatViewWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type DedicatedWorkerScope = {
  postMessage: (message: ChatViewWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ChatViewWorkerInboundMessage>) => void) => void
}

const scope = self as unknown as DedicatedWorkerScope

const handleMessage = (message: ChatViewWorkerInboundMessage) => {
  try {
    switch (message.type) {
      case 'messages': {
        const entries = buildMessageViewEntries(message.input)
        scope.postMessage({
          type: 'result',
          requestId: message.requestId,
          result: { kind: 'messages', entries }
        })
        return
      }
      case 'members': {
        const view = buildMemberListView(message.input)
        scope.postMessage({
          type: 'result',
          requestId: message.requestId,
          result: { kind: 'members', view }
        })
        return
      }
      case 'highlight': {
        const html = highlightCode(message.text, message.language)
        scope.postMessage({
          type: 'result',
          requestId: message.requestId,
          result: { kind: 'highlight', html }
        })
        return
      }
      case 'calendar':
        scope.postMessage({ type: 'result', requestId: message.requestId, result: { kind: 'calendar', text: createCalendarFile(message.event) } })
        return
      default:
        throw new Error('Unsupported chat view worker request')
    }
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
  handleMessage(message)
})
