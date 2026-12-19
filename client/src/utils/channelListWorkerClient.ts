import type { ChannelListView, ChannelListViewInput } from './channelListCore'
import type {
  ChannelListWorkerInboundMessage,
  ChannelListWorkerOutboundMessage,
  ChannelListWorkerResult
} from '../workers/channelListWorker'

type PendingChannelListRequest = {
  resolve: (result: ChannelListWorkerResult) => void
  reject: (reason: unknown) => void
}

let channelListWorker: Worker | null = null
let channelListWorkerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingChannelListRequest>()

export const isChannelListWorkerAvailable = (): boolean => {
  return !channelListWorkerUnavailable && typeof Worker !== 'undefined'
}

const rejectAllPendingRequests = (reason: Error) => {
  const pending = Array.from(pendingRequests.values())
  pendingRequests.clear()
  for (const request of pending) {
    request.reject(reason)
  }
}

const detachWorker = () => {
  const currentWorker = channelListWorker
  channelListWorker = null
  if (!currentWorker) return
  currentWorker.removeEventListener('message', handleWorkerMessage as EventListener)
  currentWorker.removeEventListener('error', handleWorkerFailure)
  currentWorker.removeEventListener('messageerror', handleWorkerFailure)
  try { currentWorker.terminate() } catch (_error) {}
}

const handleWorkerFailure = (event?: Event) => {
  event?.preventDefault()
  channelListWorkerUnavailable = true
  rejectAllPendingRequests(new Error('Channel list worker failed'))
  detachWorker()
}

const handleWorkerMessage = (event: MessageEvent<ChannelListWorkerOutboundMessage>) => {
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

  pending.reject(new Error(message.message || 'Channel list worker request failed'))
}

const ensureChannelListWorker = (): Worker | null => {
  if (channelListWorkerUnavailable) return null
  if (channelListWorker) return channelListWorker
  if (typeof Worker === 'undefined') {
    channelListWorkerUnavailable = true
    return null
  }

  try {
    const worker = new Worker(new URL('../workers/channelListWorker.ts', import.meta.url), {
      type: 'module',
      name: 'channel-list'
    })
    worker.addEventListener('message', handleWorkerMessage as EventListener)
    worker.addEventListener('error', handleWorkerFailure)
    worker.addEventListener('messageerror', handleWorkerFailure)
    channelListWorker = worker
    return worker
  } catch (_error) {
    channelListWorkerUnavailable = true
    return null
  }
}

const requestWorker = (
  buildRequest: (requestId: number) => ChannelListWorkerInboundMessage
): Promise<ChannelListWorkerResult> => {
  const worker = ensureChannelListWorker()
  if (!worker) {
    return Promise.reject(new Error('Channel list worker unavailable'))
  }

  const requestId = nextRequestId
  nextRequestId += 1

  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.kind !== 'buildView') {
          reject(new Error('Unexpected channel list worker response'))
          return
        }
        resolve(result)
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

export const computeChannelListViewInWorker = async (input: ChannelListViewInput): Promise<ChannelListView> => {
  const result = await requestWorker((requestId) => ({
    type: 'buildView',
    requestId,
    input
  }))
  if (!result.view || typeof result.view !== 'object' || !Array.isArray(result.view.categories) || !result.view.uncategorized) {
    throw new Error('Invalid channel list worker response')
  }
  return result.view
}
