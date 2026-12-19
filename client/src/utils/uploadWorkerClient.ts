import type {
  UploadWorkerInboundMessage,
  UploadWorkerOutboundMessage,
  UploadWorkerResult
} from '../workers/uploadWorker'

type ResultKind = UploadWorkerResult['kind']
type ResultFor<T extends ResultKind> = Extract<UploadWorkerResult, { kind: T }>

type PendingRequest = {
  resolve: (result: UploadWorkerResult) => void
  reject: (reason: unknown) => void
}

export type RawJsonMessageInput = {
  type: string
  payload?: Record<string, unknown>
  blob?: Blob
  field?: string
}

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()

const handleWorkerMessage = (event: MessageEvent<UploadWorkerOutboundMessage>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  const pending = pendingRequests.get(message.requestId)
  if (!pending) return
  pendingRequests.delete(message.requestId)
  if (message.type === 'result') {
    pending.resolve(message.result)
    return
  }
  pending.reject(new Error(message.message || 'Upload worker request failed'))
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

  const error = new Error('Upload worker failed')
  for (const pending of pendingRequests.values()) {
    pending.reject(error)
  }
  pendingRequests.clear()
}

const handleWorkerFailure = (event?: Event) => {
  if (event && typeof event.preventDefault === 'function') {
    event.preventDefault()
  }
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
    const created = new Worker(new URL('../workers/uploadWorker.ts', import.meta.url), {
      type: 'module',
      name: 'upload-worker'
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

const sendWorkerRequest = <T extends ResultKind>(
  buildMessage: (requestId: number) => UploadWorkerInboundMessage,
  expectedKind: T
): Promise<ResultFor<T>> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) {
    return Promise.reject(new Error('Upload worker unavailable'))
  }

  const requestId = nextRequestId
  nextRequestId += 1
  return new Promise<ResultFor<T>>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: (result) => {
        if (result.kind !== expectedKind) {
          reject(new Error('Unexpected upload worker response'))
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

export const blobToBase64 = async (blob: Blob): Promise<string> => {
  const result = await sendWorkerRequest(
    (requestId) => ({ type: 'blobToBase64', requestId, blob }),
    'base64'
  )
  if (typeof result.base64 !== 'string') {
    throw new Error('Invalid upload worker response')
  }
  return result.base64
}

export const buildRawJsonMessage = async (input: RawJsonMessageInput): Promise<string> => {
  const result = await sendWorkerRequest(
    (requestId) => ({
      type: 'buildJsonMessage',
      requestId,
      messageType: input.type,
      payload: input.payload,
      blob: input.blob,
      field: input.field || 'data_base64'
    }),
    'rawJson'
  )
  if (typeof result.rawJson !== 'string') {
    throw new Error('Invalid upload worker response')
  }
  return result.rawJson
}

export const stringifyRawJson = async (value: unknown): Promise<string> => {
  const result = await sendWorkerRequest(
    (requestId) => ({ type: 'stringify', requestId, value }),
    'rawJson'
  )
  if (typeof result.rawJson !== 'string') {
    throw new Error('Invalid upload worker response')
  }
  return result.rawJson
}

export const decodeBase64ToArrayBuffer = async (base64: string): Promise<ArrayBuffer> => {
  const result = await sendWorkerRequest(
    (requestId) => ({ type: 'decodeBase64ToArrayBuffer', requestId, base64 }),
    'arrayBuffer'
  )
  if (!(result.buffer instanceof ArrayBuffer)) {
    throw new Error('Invalid upload worker response')
  }
  return result.buffer
}
