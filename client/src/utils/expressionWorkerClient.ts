import type { ExpressionWorkerAnswer, ExpressionWorkerRequest, PreparedFile } from '../workers/expressionWorker'
import type { ExpressionKind } from './expressions'
import { soundLength } from './soundFile'

type Pending = { resolve: (file: PreparedFile) => void; reject: (error: Error) => void }
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never

const MAX_SOUND_FILE_BYTES = 5 * 1024 * 1024
const SAMPLE_RATE = 48_000
/** The worker is only needed for uploads, so it does not stay for long. */
const IDLE_MS = 30_000
let worker: Worker | null = null
let idleTimer: number | undefined
let nextId = 1
const pending = new Map<number, Pending>()

const stop = () => {
  worker?.terminate()
  worker = null
  for (const { reject } of pending.values()) reject(new Error('This file could not be prepared'))
  pending.clear()
}

const ask = (request: WithoutId<ExpressionWorkerRequest>, transfer: Transferable[] = []): Promise<PreparedFile> => {
  window.clearTimeout(idleTimer)
  if (!worker) {
    worker = new Worker(new URL('../workers/expressionWorker.ts', import.meta.url), { type: 'module', name: 'expression-worker' })
    worker.onmessage = ({ data }: MessageEvent<ExpressionWorkerAnswer>) => {
      const waiting = pending.get(data.id)
      pending.delete(data.id)
      if ('result' in data) waiting?.resolve(data.result)
      else waiting?.reject(new Error(data.error))
      if (!pending.size) idleTimer = window.setTimeout(stop, IDLE_MS)
    }
    worker.onerror = worker.onmessageerror = stop
  }
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    worker!.postMessage({ ...request, id }, transfer)
  })
}

/** Reads any sound that this browser can play. Workers cannot do this part. */
const decodeSound = async (file: File): Promise<AudioBuffer> => {
  if (file.size > MAX_SOUND_FILE_BYTES) throw new Error('Choose a sound file up to 5 MB')
  try {
    return await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer())
  } catch {
    throw new Error('This file is no sound that this device can read')
  }
}

export type PreparedExpression = PreparedFile & { /** The sound was longer than allowed. */ isCut: boolean }

/** Makes a file fit for the server: smaller pictures, shorter sounds. Rejects with a text for the member if it cannot be used. */
export const prepareExpressionFile = async (kind: ExpressionKind, file: File): Promise<PreparedExpression> => {
  if (kind !== 'sound') return { ...await ask({ type: 'picture', kind, file }), isCut: false }
  const sound = await decodeSound(file)
  const length = soundLength(sound.length, sound.sampleRate)
  const isCut = length < sound.length
  const channels = Array.from({ length: Math.min(2, sound.numberOfChannels) }, (_, index) => sound.getChannelData(index).slice(0, length))
  return { ...await ask({ type: 'sound', channels, rate: sound.sampleRate, isCut }, channels.map(({ buffer }) => buffer)), isCut }
}
