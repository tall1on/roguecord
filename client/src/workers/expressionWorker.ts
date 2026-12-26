import { checkMedia, inspectPicture } from '../../../server/src/expressions/media'
import { EXPRESSION_RULES, type ExpressionKind } from '../utils/expressions'
import { encodeWav } from '../utils/soundFile'

/** Prepares files of emoji, stickers and sounds for the server. */
export type ExpressionWorkerRequest = { id: number } & (
  | { type: 'picture'; kind: ExpressionKind; file: Blob }
  | { type: 'sound'; channels: Float32Array[]; rate: number; isCut: boolean }
)
export type PreparedFile = { base64: string; blob: Blob }
export type ExpressionWorkerAnswer = { id: number } & ({ result: PreparedFile } | { error: string })

type Scope = {
  postMessage: (message: ExpressionWorkerAnswer) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent<ExpressionWorkerRequest>) => void) => void
  FileReaderSync: new () => { readAsDataURL: (blob: Blob) => string }
}
const scope = self as unknown as Scope

const MAX_SOURCE_BYTES = 20 * 1024 * 1024
/** What stays untouched when it is small enough. Photos are always written again, because they can say where they were taken. */
const KEPT = ['png', 'gif', 'webp']

const finish = (kind: ExpressionKind, data: Uint8Array): PreparedFile => {
  const media = checkMedia(kind, data)
  if (typeof media === 'string') throw new Error(media)
  const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: media.mimeType })
  return { base64: new scope.FileReaderSync().readAsDataURL(blob).replace(/^[^,]*,/, ''), blob }
}

const scaleDown = async (kind: ExpressionKind, file: Blob): Promise<Uint8Array> => {
  const { side, bytes } = EXPRESSION_RULES[kind]
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('This file is no picture that can be used')
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height)
    for (let wanted = Math.min(side, longest); wanted >= 16; wanted = Math.floor(wanted * 0.75)) {
      const scale = wanted / longest
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
      const context = canvas.getContext('2d')
      if (!context) break
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      // Browsers that cannot write WebP make a PNG of it.
      const result = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
      if (result.size <= bytes) return new Uint8Array(await result.arrayBuffer())
    }
  } finally {
    bitmap.close()
  }
  throw new Error('This picture could not be made small enough')
}

const preparePicture = async (kind: ExpressionKind, file: Blob): Promise<PreparedFile> => {
  if (file.size > MAX_SOURCE_BYTES) throw new Error('Choose a file up to 20 MB')
  const data = new Uint8Array(await file.arrayBuffer())
  const found = inspectPicture(data)
  const { bytes, side, maxSide } = EXPRESSION_RULES[kind]
  if (found?.animated) {
    if (data.length > bytes || Math.max(found.width, found.height) > maxSide) {
      throw new Error(`Animated pictures cannot be scaled down here. They can have at most ${bytes / 1024} KB and ${maxSide} pixels`)
    }
    return finish(kind, data)
  }
  const isReady = found && KEPT.includes(found.extension) && data.length <= bytes && Math.max(found.width, found.height) <= side
  return finish(kind, isReady ? data : await scaleDown(kind, file))
}

scope.addEventListener('message', async ({ data: request }) => {
  const { id } = request
  try {
    const result = request.type === 'picture'
      ? await preparePicture(request.kind, request.file)
      : finish('sound', encodeWav(request.channels, request.rate, request.isCut))
    scope.postMessage({ id, result })
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : 'This file cannot be used' })
  }
})
