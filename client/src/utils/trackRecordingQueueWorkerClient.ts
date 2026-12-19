import type {
  TrackRecordingQueueWorkerInboundMessage,
  TrackRecordingQueueWorkerOutboundMessage,
  TrackRecordingQueueWorkerResult
} from '../workers/trackRecordingQueueWorker'
import type {
  QueuedTrackRecording,
  QueuedTrackRecordingMetadata
} from './trackRecordingQueueCore'

type PendingRequest = {
  resolve: (result: TrackRecordingQueueWorkerResult) => void
  reject: (reason: unknown) => void
}

type ResultType = TrackRecordingQueueWorkerResult['type']
type ResultFor<T extends ResultType> = Extract<TrackRecordingQueueWorkerResult, { type: T }>

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()

const handleWorkerMessage = (event: MessageEvent<TrackRecordingQueueWorkerOutboundMessage>) => {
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
  pending.reject(new Error(message.message || 'Track recording queue worker request failed'))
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
  const error = new Error('Track recording queue worker failed')
  for (const pending of pendingRequests.values()) pending.reject(error)
  pendingRequests.clear()
}

const handleWorkerFailure = (event?: Event) => {
  if (event && typeof event.preventDefault === 'function') event.preventDefault()
  workerUnavailable = true
  resetWorker()
}

const ensureWorker = (): Worker | null => {
  if (workerUnavailable) return null
  if (worker) return worker
  if (typeof Worker === 'undefined') return null
  try {
    const created = new Worker(new URL('../workers/trackRecordingQueueWorker.ts', import.meta.url), {
      type: 'module',
      name: 'track-recording-queue'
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
  buildMessage: (requestId: number) => TrackRecordingQueueWorkerInboundMessage,
  expectedType: T
): Promise<ResultFor<T>> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) return Promise.reject(new Error('Track recording queue worker unavailable'))

  const requestId = nextRequestId
  nextRequestId += 1
  return new Promise<ResultFor<T>>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.type !== expectedType) {
          reject(new Error('Unexpected track recording queue worker response'))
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

export const isTrackRecordingQueueWorkerAvailable = (): boolean =>
  !workerUnavailable && typeof Worker !== 'undefined'

export const putTrackRecordingInWorker = async (entry: QueuedTrackRecording): Promise<void> => {
  await sendWorkerRequest((requestId) => ({ type: 'put', requestId, entry }), 'put')
}

export const listTrackRecordingMetadataInWorker = async (): Promise<QueuedTrackRecordingMetadata[]> => {
  const result = await sendWorkerRequest((requestId) => ({ type: 'listMetadata', requestId }), 'listMetadata')
  return result.entries
}

export const listTrackRecordingsInWorker = async (): Promise<QueuedTrackRecording[]> => {
  const result = await sendWorkerRequest((requestId) => ({ type: 'listAll', requestId }), 'listAll')
  return result.entries
}

export const getTrackRecordingInWorker = async (runId: string): Promise<QueuedTrackRecording | null> => {
  const result = await sendWorkerRequest((requestId) => ({ type: 'get', requestId, runId }), 'get')
  return result.entry
}

export const deleteTrackRecordingInWorker = async (runId: string): Promise<void> => {
  await sendWorkerRequest((requestId) => ({ type: 'delete', requestId, runId }), 'delete')
}

export const countTrackRecordingsInWorker = async (): Promise<number> => {
  const result = await sendWorkerRequest((requestId) => ({ type: 'count', requestId }), 'count')
  return result.count
}

export const clearTrackRecordingsInWorker = async (): Promise<void> => {
  await sendWorkerRequest((requestId) => ({ type: 'clear', requestId }), 'clear')
}
