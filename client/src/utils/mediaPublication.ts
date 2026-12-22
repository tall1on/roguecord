export type MediaSourceType = 'mic' | 'screen' | 'screen-audio' | 'camera'

// Capture belongs to the share, not the short-lived mediasoup producer. Keeping
// these lifetimes separate also preserves local previews and drive recordings.
export function createMediaPublication(options: {
  channelId: string
  source: MediaSourceType
  transport: any
  track: MediaStreamTrack
  produce: (track: MediaStreamTrack, offerId: string, isWanted: () => boolean) => Promise<any>
  send: (type: string, payload: Record<string, unknown>) => void
  onStart: (producer: any) => void
  onStop: (id: string) => void
  onError: (error: unknown) => void
}) {
  const { channelId, source, transport, send } = options
  const offerId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
  const offer = { channel_id: channelId, transport_id: transport.id, source, offer_id: offerId }
  let track = options.track
  let live: any = null
  let starting = false
  let wanted = false
  let closed = false
  let paused = false
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let onTransportClose: (() => void) | undefined

  function stop() {
    clearTimeout(retry)
    if (!live) return
    const { id } = live
    live.close()
    live = null
    options.onStop(id)
    send('close_producer', { channel_id: channelId, producer_id: id })
  }

  async function start() {
    clearTimeout(retry)
    if (closed || !wanted || starting || live || track.readyState === 'ended') return
    starting = true
    try {
      let published = track
      live = await options.produce(published, offerId, () => wanted && !closed && !transport.closed)
      while (!closed && wanted && published !== track) {
        published = track
        await live.replaceTrack({ track: published })
      }
      if (closed || !wanted || transport.closed || !live) return stop()
      if (paused) live.pause()
      failures = 0
      options.onStart(live)
    } catch (error) {
      stop()
      if (!closed && wanted) {
        options.onError(error)
        // The server asks only once, so nobody else would start this again.
        retry = setTimeout(start, Math.min(30_000, 1000 * 2 ** failures++))
      }
    } finally {
      starting = false
    }
  }

  function close() {
    if (closed) return
    closed = true
    transport.observer?.off('close', transportClosed)
    stop()
    send('media_offer', { ...offer, available: false })
  }
  function transportClosed() {
    close()
    onTransportClose?.()
  }
  transport.observer?.on('close', transportClosed)
  send('media_offer', { ...offer, available: true })
  return {
    offerId, close,
    get live() { return live },
    get closed() { return closed },
    get paused() { return paused },
    on(_event: 'transportclose', handler: () => void) { onTransportClose = handler },
    setDemand(enabled: boolean) {
      wanted = enabled
      if (enabled) return start()
      stop()
    },
    pause() { paused = true; live?.pause() },
    resume() { paused = false; live?.resume(); void start() },
    async replaceTrack(next: MediaStreamTrack | { track: MediaStreamTrack }) {
      track = 'track' in next ? next.track : next
      if (live && !starting) await live.replaceTrack({ track })
      else await start()
    }
  }
}
