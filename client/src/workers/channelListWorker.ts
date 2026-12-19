import {
  buildChannelListView,
  type ChannelListView,
  type ChannelListViewInput
} from '../utils/channelListCore'

export type ChannelListWorkerInboundMessage = {
  type: 'buildView'
  requestId: number
  input: ChannelListViewInput
}

export type ChannelListWorkerResult = {
  kind: 'buildView'
  view: ChannelListView
}

export type ChannelListWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: ChannelListWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type DedicatedWorkerScope = {
  postMessage: (message: ChannelListWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ChannelListWorkerInboundMessage>) => void) => void
}

const scope = self as unknown as DedicatedWorkerScope

const handleMessage = (message: ChannelListWorkerInboundMessage) => {
  try {
    if (message.type !== 'buildView') {
      throw new Error('Unsupported channel list worker request')
    }

    const view = buildChannelListView(message.input)
    scope.postMessage({
      type: 'result',
      requestId: message.requestId,
      result: { kind: 'buildView', view }
    })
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
