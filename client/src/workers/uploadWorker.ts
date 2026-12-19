export type UploadWorkerInboundMessage =
  | { type: 'blobToBase64'; requestId: number; blob: Blob }
  | {
    type: 'buildJsonMessage'
    requestId: number
    messageType: string
    payload?: Record<string, unknown>
    blob?: Blob
    field?: string
  }
  | { type: 'stringify'; requestId: number; value: unknown }
  | { type: 'decodeBase64ToArrayBuffer'; requestId: number; base64: string }

export type UploadWorkerResult =
  | { kind: 'base64'; base64: string }
  | { kind: 'rawJson'; rawJson: string }
  | { kind: 'arrayBuffer'; buffer: ArrayBuffer }

export type UploadWorkerOutboundMessage =
  | { type: 'result'; requestId: number; result: UploadWorkerResult }
  | { type: 'error'; requestId: number; message: string }

type FileReaderSyncLike = {
  readAsArrayBuffer: (blob: Blob) => ArrayBuffer
}

type FileReaderSyncConstructor = new () => FileReaderSyncLike

type DedicatedWorkerScope = {
  postMessage: (message: UploadWorkerOutboundMessage, transfer?: Transferable[]) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<UploadWorkerInboundMessage>) => void) => void
  FileReaderSync?: FileReaderSyncConstructor
  atob?: (data: string) => string
  btoa?: (data: string) => string
}

const scope = self as unknown as DedicatedWorkerScope
const BASE64_CHUNK_SIZE = 0x8000

const readBlobAsArrayBuffer = async (blob: Blob): Promise<ArrayBuffer> => {
  const Reader = scope.FileReaderSync
  if (Reader) {
    try {
      const reader = new Reader()
      const buffer = reader.readAsArrayBuffer(blob)
      if (buffer instanceof ArrayBuffer) {
        return buffer
      }
    } catch (_error) {
      // Fall through to Blob.arrayBuffer() when FileReaderSync is unavailable or fails.
    }
  }

  return await blob.arrayBuffer()
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  const encode = scope.btoa
  if (typeof encode !== 'function') {
    throw new Error('Base64 encoding is unavailable')
  }

  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_SIZE, bytes.length))
    parts.push(String.fromCharCode.apply(null, chunk as unknown as number[]))
  }
  return encode.call(scope, parts.join(''))
}

const blobToBase64 = async (blob: Blob): Promise<string> => {
  const buffer = await readBlobAsArrayBuffer(blob)
  return bytesToBase64(new Uint8Array(buffer))
}

const decodeBase64 = (base64: string): ArrayBuffer => {
  const decode = scope.atob
  if (typeof decode !== 'function') {
    throw new Error('Base64 decoding is unavailable')
  }

  const binary = decode.call(scope, base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

const stringifyValue = (value: unknown): string => {
  const raw = JSON.stringify(value)
  if (typeof raw !== 'string') {
    throw new Error('Failed to serialize message')
  }
  return raw
}

const buildJsonMessage = async (
  messageType: string,
  payload: Record<string, unknown> | undefined,
  blob: Blob | undefined,
  field: string | undefined
): Promise<string> => {
  let nextPayload: Record<string, unknown> = payload || {}
  if (blob) {
    const base64 = await blobToBase64(blob)
    nextPayload = { ...nextPayload, [field || 'data_base64']: base64 }
  }
  return stringifyValue({ type: messageType, payload: nextPayload })
}

const postResult = (requestId: number, result: UploadWorkerResult, transfer?: Transferable[]) => {
  if (transfer) {
    scope.postMessage({ type: 'result', requestId, result }, transfer)
    return
  }
  scope.postMessage({ type: 'result', requestId, result })
}

const handleRequest = async (message: UploadWorkerInboundMessage) => {
  try {
    if (message.type === 'blobToBase64') {
      postResult(message.requestId, { kind: 'base64', base64: await blobToBase64(message.blob) })
      return
    }

    if (message.type === 'buildJsonMessage') {
      const rawJson = await buildJsonMessage(message.messageType, message.payload, message.blob, message.field)
      postResult(message.requestId, { kind: 'rawJson', rawJson })
      return
    }

    if (message.type === 'stringify') {
      postResult(message.requestId, { kind: 'rawJson', rawJson: stringifyValue(message.value) })
      return
    }

    if (message.type === 'decodeBase64ToArrayBuffer') {
      const buffer = decodeBase64(message.base64)
      postResult(message.requestId, { kind: 'arrayBuffer', buffer }, [buffer])
      return
    }

    throw new Error('Unsupported upload worker request')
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
  void handleRequest(message)
})
