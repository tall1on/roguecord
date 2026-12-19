import {
  buildMemberListView,
  buildMessageViewEntries,
  type ChatViewEntry,
  type ChatViewMemberListView,
  type ChatViewMembersInput,
  type ChatViewMessagesInput
} from '../utils/chatViewCore'

export type ChatViewWorkerInboundMessage =
  | { type: 'messages'; requestId: number; input: ChatViewMessagesInput }
  | { type: 'members'; requestId: number; input: ChatViewMembersInput }

export type ChatViewWorkerResult =
  | { kind: 'messages'; entries: ChatViewEntry[] }
  | { kind: 'members'; view: ChatViewMemberListView }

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
