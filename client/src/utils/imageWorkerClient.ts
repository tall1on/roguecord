import type { ImageWorkerInboundMessage, ImageWorkerOutboundMessage } from '../workers/imageWorker'

export type ImageDataUrlOptions = {
  maxSide?: number
}

type PendingRequest = {
  resolve: (value: string) => void
  reject: (reason: unknown) => void
}

let worker: Worker | null = null
let workerUnavailable = false
let nextRequestId = 1
const pendingRequests = new Map<number, PendingRequest>()

const handleWorkerMessage = (event: MessageEvent<ImageWorkerOutboundMessage>) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  const pending = pendingRequests.get(message.id)
  if (!pending) return

  pendingRequests.delete(message.id)
  if (message.type === 'result') {
    pending.resolve(message.result.dataUrl)
    return
  }
  pending.reject(new Error(message.message || 'Image worker request failed'))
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

  const error = new Error('Image worker failed')
  for (const pending of pendingRequests.values()) {
    pending.reject(error)
  }
  pendingRequests.clear()
}

const handleWorkerFailure = () => {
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
    const created = new Worker(new URL('../workers/imageWorker.ts', import.meta.url), {
      type: 'module',
      name: 'image-worker'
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

const sendWorkerRequest = (
  buildMessage: (id: number) => ImageWorkerInboundMessage
): Promise<string> => {
  const activeWorker = ensureWorker()
  if (!activeWorker) {
    return Promise.reject(new Error('Image worker unavailable'))
  }

  const id = nextRequestId
  nextRequestId += 1
  return new Promise<string>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject })
    try {
      activeWorker.postMessage(buildMessage(id))
    } catch (error) {
      pendingRequests.delete(id)
      reject(error)
    }
  })
}

const readBlobAsDataUrlMainThread = (blob: Blob): Promise<string> => new Promise<string>((resolve, reject) => {
  if (typeof FileReader === 'undefined') {
    reject(new Error('FileReader is unavailable'))
    return
  }

  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      resolve(reader.result)
      return
    }
    reject(new Error('Failed to read image as data URL'))
  }
  reader.onerror = () => reject(reader.error || new Error('Failed to read image as data URL'))
  reader.readAsDataURL(blob)
})

export const prepareInboxImage = (blob: Blob) => sendWorkerRequest(id => ({ type: 'inboxImage', id, blob }))

export const blobToDataUrl = async (blob: Blob): Promise<string> => {
  try {
    const dataUrl = await sendWorkerRequest((id) => ({
      type: 'blobToDataUrl',
      id,
      blob
    }))
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
      return dataUrl
    }
  } catch (_error) {
    // Fall through to the main-thread fallback.
  }

  return readBlobAsDataUrlMainThread(blob)
}

export async function imageBlobToDataUrl(blob: Blob, options: ImageDataUrlOptions = {}): Promise<string> {
  try {
    const dataUrl = await sendWorkerRequest((id) => ({
      type: 'imageToDataUrl',
      id,
      blob,
      maxSide: options.maxSide
    }))
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
      return dataUrl
    }
  } catch (_error) {
    // Fall through to the main-thread fallback.
  }

  return readBlobAsDataUrlMainThread(blob)
}
