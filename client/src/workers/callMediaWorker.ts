import { createCallKeys, createOpener, createSealer, type CallSecrets, type CallSource } from '../utils/callCrypto'

// Encrypts and decrypts the frames of a private call. What cannot be encrypted or decrypted is dropped.

type Frame = { data: ArrayBuffer }
type Stream = { source: CallSource; own: boolean }
type Streams = { readable: ReadableStream<Frame>; writable: WritableStream<Frame> }
type Message = { type: 'start'; me: string; secrets: CallSecrets } | ({ type: 'streams' } & Stream & Streams)
type Work = (data: ArrayBuffer) => Promise<ArrayBuffer>

let start: (message: { me: string; secrets: CallSecrets }) => void
const started = new Promise<{ me: string; secrets: CallSecrets }>((resolve) => { start = resolve })
const keys = started.then(({ secrets }) => createCallKeys(secrets))
/** Kept for the whole call, also when a camera is turned off and on, so that counters go on. */
const works = new Map<string, Promise<Work>>()

const createWork = async ({ source, own }: Stream): Promise<Work> => {
  const { me, secrets: { caller, callee } } = await started
  const key = await (await keys)(own ? me : me === caller ? callee : caller, source, own ? 'encrypt' : 'decrypt')
  return own ? createSealer(key, source) : createOpener(key, source)
}

const FAILURES_TO_REPORT = 150
function run(stream: Stream, { readable, writable }: Streams) {
  const name = `${stream.own}:${stream.source}`
  if (!works.has(name)) works.set(name, createWork(stream))
  const work = works.get(name)!
  let failures = 0
  void readable.pipeThrough(new TransformStream<Frame, Frame>({
    async transform(frame, controller) {
      try {
        frame.data = await (await work)(frame.data)
      } catch {
        if (++failures === FAILURES_TO_REPORT) postMessage({ type: 'unreadable', source: stream.source })
        return
      }
      failures = 0
      controller.enqueue(frame)
    }
  })).pipeTo(writable).catch(() => { /* The track ended. */ })
}

self.onmessage = ({ data }: MessageEvent<Message>) => {
  if (data.type === 'start') start(data)
  else run(data, data)
}
self.addEventListener('rtctransform', (event) => {
  const { transformer } = event as unknown as { transformer: Streams & { options: Stream } }
  run(transformer.options, transformer)
})
