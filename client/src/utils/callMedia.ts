import { Device } from 'mediasoup-client'
import type { Consumer, Producer, Transport } from 'mediasoup-client/types'
import { CALL_SOURCES, type CallSecrets, type CallSource } from './callCrypto'

export type AskServer = (type: string, payload?: object) => Promise<any>
type Options = {
  ask: AskServer
  me: string
  secrets: CallSecrets
  onRemote: (source: CallSource, track: MediaStreamTrack | null) => void
  onConnection: (state: 'connected' | 'lost' | 'failed') => void
  /** What arrives does not fit the keys. */
  onUnreadable: () => void
}

const BITRATES: Record<CallSource, number> = { microphone: 48_000, sound: 128_000, camera: 1_500_000, screen: 3_000_000 }
const LOST_MS = 4000
const RESTARTS = 5

/** The media of a private call. The server of the call passes it on and cannot read it. */
export async function createCallMedia({ ask, me, secrets, onRemote, onConnection, onUnreadable }: Options) {
  const worker = new Worker(new URL('../workers/callMediaWorker.ts', import.meta.url), { type: 'module', name: 'private call' })
  worker.onmessage = ({ data }) => { if (data.type === 'unreadable') onUnreadable() }
  worker.postMessage({ type: 'start', me, secrets })
  const usesScript = typeof RTCRtpScriptTransform === 'function' && 'transform' in RTCRtpSender.prototype

  /** Runs before anything is sent or played. If it throws, there is no track. */
  const encrypt = (end: RTCRtpSender | RTCRtpReceiver, source: CallSource, own: boolean) => {
    if (usesScript) {
      end.transform = new RTCRtpScriptTransform(worker, { source, own })
      return
    }
    const { readable, writable } = (end as any).createEncodedStreams()
    worker.postMessage({ type: 'streams', source, own, readable, writable }, [readable, writable])
  }

  const device = new Device()
  const producers = new Map<CallSource, Producer>()
  const consumers = new Map<CallSource, Consumer>()
  const transports: Partial<Record<'send' | 'receive', Transport>> = {}
  let closed = false
  let lostTimer: ReturnType<typeof setTimeout> | undefined
  let restarts = 0

  const checkConnection = () => {
    const states = Object.values(transports).map(({ connectionState }) => connectionState)
    if (closed) return
    if (states.some((state) => state === 'disconnected' || state === 'failed')) {
      lostTimer ??= setTimeout(restart, states.includes('failed') ? 0 : LOST_MS)
    } else if (states.includes('connected') && !states.includes('connecting')) {
      clearTimeout(lostTimer)
      lostTimer = undefined
      restarts = 0
      onConnection('connected')
    }
  }
  async function restart() {
    if (closed) return
    if (++restarts > RESTARTS) return onConnection('failed')
    onConnection('lost')
    for (const direction of ['send', 'receive'] as const) {
      const transport = transports[direction]
      if (!transport || transport.closed || transport.connectionState === 'new') continue
      try {
        const { iceParameters } = await ask('call_restart', { direction })
        if (closed) return
        await transport.restartIce({ iceParameters })
      } catch {
        // The next try can work, for example when the connection to the server is back.
      }
    }
    if (closed) return
    lostTimer = setTimeout(() => {
      lostTimer = undefined
      checkConnection()
    }, LOST_MS)
  }

  const stopRemote = (source: CallSource) => {
    const consumer = consumers.get(source)
    if (!consumer) return
    consumer.close()
    consumers.delete(source)
    onRemote(source, null)
  }
  /** Tells the server that this side is ready. Also after the connection to it was lost, because something can have changed. */
  const announce = async () => {
    const { sources } = await ask('call_ready', { capabilities: device.recvRtpCapabilities })
    if (Array.isArray(sources)) for (const source of [...consumers.keys()]) if (!sources.includes(source)) stopRemote(source)
  }

  const close = () => {
    closed = true
    clearTimeout(lostTimer)
    for (const transport of Object.values(transports)) transport.close()
    producers.clear()
    consumers.clear()
    worker.terminate()
  }

  try {
    const { capabilities, send, receive, iceServers, iceTransportPolicy } = await ask('call_media')
    await device.load({ routerRtpCapabilities: capabilities })
    const settings = {
      iceServers, iceTransportPolicy,
      additionalSettings: usesScript ? undefined : { encodedInsertableStreams: true } as Partial<RTCConfiguration>
    }
    transports.send = device.createSendTransport({ ...send, ...settings })
    transports.receive = device.createRecvTransport({ ...receive, ...settings })
    for (const direction of ['send', 'receive'] as const) {
      const transport = transports[direction]!
      transport.on('connect', ({ dtlsParameters }, done, fail) => { ask('call_connect', { direction, dtls: dtlsParameters }).then(done, fail) })
      transport.on('connectionstatechange', checkConnection)
    }
    transports.send.on('produce', ({ rtpParameters, appData }, done, fail) => {
      ask('call_produce', { direction: 'send', source: appData.source, rtp: rtpParameters }).then(({ id }) => done({ id }), fail)
    })
    await announce()
  } catch (error) {
    close()
    throw error
  }

  return {
    announce, close,
    /** Sends a track. The same source again only gets the new track. */
    async publish(source: CallSource, track: MediaStreamTrack | null) {
      const current = producers.get(source)
      if (current && !current.closed) return current.replaceTrack({ track })
      if (!track || closed) return
      const producer = await transports.send!.produce({
        track, stopTracks: false, appData: { source },
        encodings: [{ maxBitrate: BITRATES[source] }],
        codecOptions: source === 'sound' ? { opusStereo: true, opusDtx: false } : { opusDtx: false, opusFec: true },
        onRtpSender: (sender) => encrypt(sender, source, true)
      })
      if (closed) return producer.close()
      producers.set(source, producer)
    },
    unpublish(source: CallSource) {
      const producer = producers.get(source)
      if (!producer) return
      producers.delete(source)
      producer.close()
      ask('call_stop', { source }).catch(() => {})
    },
    /** A track of the other side. */
    async receive({ id, producerId, source, kind, rtpParameters }: any) {
      if (closed || !CALL_SOURCES.includes(source)) return
      stopRemote(source)
      const consumer = await transports.receive!.consume({
        id, producerId, kind, rtpParameters, streamId: source, onRtpReceiver: (receiver) => encrypt(receiver, source, false)
      })
      if (closed) return consumer.close()
      consumers.set(source, consumer)
      onRemote(source, consumer.track)
      await ask('call_resume', { id })
    },
    stopped(id: string) {
      for (const [source, consumer] of consumers) if (consumer.id === id) stopRemote(source)
    }
  }
}
export type CallMedia = Awaited<ReturnType<typeof createCallMedia>>
