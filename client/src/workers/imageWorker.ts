import { MAX_IMAGE_URL } from '../utils/inboxContent'

export type ImageWorkerResult = {
  dataUrl: string
  width?: number
  height?: number
}

export type ImageWorkerInboundMessage =
  | { type: 'blobToDataUrl'; id: number; blob: Blob }
  | { type: 'inboxImage'; id: number; blob: Blob }
  | { type: 'imageToDataUrl'; id: number; blob: Blob; maxSide?: number; mimeType?: string }

export type ImageWorkerOutboundMessage =
  | { type: 'result'; id: number; result: ImageWorkerResult }
  | { type: 'error'; id: number; message: string }

type FileReaderSyncLike = {
  readAsDataURL: (blob: Blob) => string
}

type FileReaderSyncConstructor = new () => FileReaderSyncLike

type CreateImageBitmapOptions = {
  imageOrientation?: 'from-image' | 'none' | 'flipY'
}

type CreateImageBitmapFn = (source: Blob, options?: CreateImageBitmapOptions) => Promise<ImageBitmap>

type DedicatedWorkerScope = {
  postMessage: (message: ImageWorkerOutboundMessage) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ImageWorkerInboundMessage>) => void) => void
  FileReaderSync?: FileReaderSyncConstructor
  createImageBitmap?: CreateImageBitmapFn
  OffscreenCanvas?: typeof OffscreenCanvas
  btoa?: (data: string) => string
}

const scope = self as unknown as DedicatedWorkerScope

const RESIZABLE_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const BASE64_CHUNK_SIZE = 0x8000
const RESIZE_QUALITY = 0.9

const normalizeMimeType = (mimeType: string | undefined): string => {
  const normalized = (mimeType || '').trim().toLowerCase()
  if (normalized === 'image/jpg') return 'image/jpeg'
  return normalized
}

const normalizeMaxSide = (maxSide: number | undefined): number => {
  if (typeof maxSide !== 'number' || !Number.isFinite(maxSide) || maxSide <= 0) return 0
  return Math.max(1, Math.floor(maxSide))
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

const readBlobAsDataUrl = async (blob: Blob): Promise<string> => {
  const Reader = scope.FileReaderSync
  if (Reader) {
    try {
      const reader = new Reader()
      const result = reader.readAsDataURL(blob)
      if (typeof result === 'string' && result.startsWith('data:')) {
        return result
      }
    } catch (_error) {
      // Fall through to arrayBuffer + base64 encoding.
    }
  }

  const buffer = await blob.arrayBuffer()
  const base64 = bytesToBase64(new Uint8Array(buffer))
  const mimeType = blob.type || 'application/octet-stream'
  return `data:${mimeType};base64,${base64}`
}

const decodeImageBitmap = async (blob: Blob): Promise<ImageBitmap | null> => {
  const createBitmap = scope.createImageBitmap
  if (typeof createBitmap !== 'function') return null

  try {
    return await createBitmap.call(scope, blob, { imageOrientation: 'from-image' })
  } catch (_error) {
    // Some implementations do not support the options argument; retry with defaults.
  }

  try {
    return await createBitmap.call(scope, blob)
  } catch (_error) {
    return null
  }
}

const computeTargetDimensions = (width: number, height: number, maxSide: number) => {
  const longestSide = Math.max(width, height)
  if (maxSide <= 0 || longestSide <= maxSide || longestSide <= 0) {
    return { width, height }
  }

  const scale = maxSide / longestSide
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

const resizeImageBitmap = async (
  bitmap: ImageBitmap,
  width: number,
  height: number,
  mimeType: string,
  quality = RESIZE_QUALITY
): Promise<Blob | null> => {
  const OffscreenCanvasCtor = scope.OffscreenCanvas
  if (!OffscreenCanvasCtor) return null

  try {
    const canvas = new OffscreenCanvasCtor(width, height)
    const convertToBlob = (canvas as unknown as {
      convertToBlob?: (options?: { type?: string; quality?: number }) => Promise<Blob>
    }).convertToBlob
    if (typeof convertToBlob !== 'function') return null

    const context = canvas.getContext('2d')
    if (!context) return null

    context.imageSmoothingEnabled = true
    try {
      context.imageSmoothingQuality = 'high'
    } catch (_error) {
      // Optional quality hint not supported by every implementation.
    }
    context.drawImage(bitmap, 0, 0, width, height)

    if (mimeType === 'image/png') {
      return await convertToBlob.call(canvas, { type: mimeType })
    }
    return await convertToBlob.call(canvas, { type: mimeType, quality })
  } catch (_error) {
    return null
  }
}

const processImageToDataUrl = async (
  blob: Blob,
  maxSide: number,
  mimeTypeOverride?: string
): Promise<ImageWorkerResult> => {
  const mimeType = normalizeMimeType(mimeTypeOverride || blob.type)

  if (maxSide <= 0 || mimeType === 'image/gif' || !RESIZABLE_IMAGE_MIME_TYPES.has(mimeType)) {
    return { dataUrl: await readBlobAsDataUrl(blob) }
  }

  const bitmap = await decodeImageBitmap(blob)
  if (!bitmap) {
    return { dataUrl: await readBlobAsDataUrl(blob) }
  }

  try {
    const sourceWidth = bitmap.width
    const sourceHeight = bitmap.height
    const target = computeTargetDimensions(sourceWidth, sourceHeight, maxSide)

    if (target.width === sourceWidth && target.height === sourceHeight) {
      return {
        dataUrl: await readBlobAsDataUrl(blob),
        width: sourceWidth,
        height: sourceHeight
      }
    }

    const resizedBlob = await resizeImageBitmap(bitmap, target.width, target.height, mimeType)
    if (!resizedBlob) {
      return {
        dataUrl: await readBlobAsDataUrl(blob),
        width: sourceWidth,
        height: sourceHeight
      }
    }

    return {
      dataUrl: await readBlobAsDataUrl(resizedBlob),
      width: target.width,
      height: target.height
    }
  } finally {
    try { bitmap.close() } catch (_error) { /* no-op */ }
  }
}

async function inboxImage(blob: Blob): Promise<ImageWorkerResult> {
  if (!RESIZABLE_IMAGE_MIME_TYPES.has(blob.type) || blob.size > 20 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG or WebP up to 20 MB.')
  }
  const bitmap = await decodeImageBitmap(blob)
  if (!bitmap) throw new Error('Could not decode this image.')
  try {
    for (let side = Math.min(800, Math.max(bitmap.width, bitmap.height)); side > 0; side = Math.floor(side * 0.7)) {
      const { width, height } = computeTargetDimensions(bitmap.width, bitmap.height, side)
      const result = await resizeImageBitmap(bitmap, width, height, 'image/webp', 0.75)
      if (!result) break
      if (result.size <= (MAX_IMAGE_URL - 24) * 3 / 4) return { dataUrl: await readBlobAsDataUrl(result) }
      if (side <= 64) break
    }
    throw new Error('Could not compress this image. Try a smaller one.')
  } finally {
    bitmap.close()
  }
}

const handleRequest = async (message: ImageWorkerInboundMessage) => {
  try {
    if (!message.blob) {
      throw new Error('No image blob provided')
    }

    if (message.type === 'inboxImage') {
      scope.postMessage({ type: 'result', id: message.id, result: await inboxImage(message.blob) })
      return
    }
    if (message.type === 'blobToDataUrl') {
      const dataUrl = await readBlobAsDataUrl(message.blob)
      scope.postMessage({ type: 'result', id: message.id, result: { dataUrl } })
      return
    }

    if (message.type === 'imageToDataUrl') {
      const result = await processImageToDataUrl(
        message.blob,
        normalizeMaxSide(message.maxSide),
        message.mimeType
      )
      scope.postMessage({ type: 'result', id: message.id, result })
      return
    }

    throw new Error('Unsupported image worker request')
  } catch (error) {
    scope.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : String(error)
    })
  }
}

scope.addEventListener('message', (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (typeof message.id !== 'number') return
  void handleRequest(message)
})
