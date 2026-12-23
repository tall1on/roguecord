export type SimulcastVideoLayer = {
  rid: string
  width: number
  height: number
  frameRate: number
  scaleResolutionDownBy: number
  maxBitrate: number
  maxFramerate: number
  targetBitrate: number
}

export type SimulcastVideoInfo = {
  spatialLayers: number
  temporalLayers: number
  layers: SimulcastVideoLayer[]
}

const MAX_SIMULCAST_LAYERS = 4
const MAX_VIDEO_BITRATE = 100_000_000

const clampNumber = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const finiteNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
)

const boundedNumber = (value: unknown, min: number, max: number, fallback: number): number => {
  const numeric = finiteNumber(value)
  return numeric == null ? fallback : clampNumber(numeric, min, max)
}

const boundedInteger = (value: unknown, min: number, max: number, fallback: number): number => (
  Math.round(boundedNumber(value, min, max, fallback))
)

export function sanitizeSimulcastVideoInfo(value: unknown): SimulcastVideoInfo | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const rawLayers = Array.isArray(record.layers) ? record.layers.slice(0, MAX_SIMULCAST_LAYERS) : []
  const layers: SimulcastVideoLayer[] = []

  rawLayers.forEach((rawLayer, index) => {
    if (!rawLayer || typeof rawLayer !== 'object' || Array.isArray(rawLayer)) return
    const layer = rawLayer as Record<string, unknown>
    const rid = typeof layer.rid === 'string' && layer.rid.trim().length > 0
      ? layer.rid.trim().slice(0, 16)
      : `r${index}`
    layers.push({
      rid,
      width: boundedInteger(layer.width, 0, 16_384, 0),
      height: boundedInteger(layer.height, 0, 16_384, 0),
      frameRate: boundedNumber(layer.frameRate, 0, 240, 0),
      scaleResolutionDownBy: boundedNumber(layer.scaleResolutionDownBy, 1, 16, 1),
      maxBitrate: boundedInteger(layer.maxBitrate, 0, MAX_VIDEO_BITRATE, 0),
      maxFramerate: boundedNumber(layer.maxFramerate, 0, 240, 0),
      targetBitrate: boundedInteger(layer.targetBitrate, 0, MAX_VIDEO_BITRATE, 0)
    })
  })

  if (layers.length === 0) return null

  return {
    spatialLayers: layers.length,
    temporalLayers: boundedInteger(record.temporalLayers, 1, MAX_SIMULCAST_LAYERS, 1),
    layers
  }
}

const getTemporalLayersFromEncoding = (encoding: unknown, fallback: number): number => {
  if (!encoding || typeof encoding !== 'object') return fallback
  const scalabilityMode = (encoding as Record<string, unknown>).scalabilityMode
  if (typeof scalabilityMode !== 'string') return fallback
  const match = /T(\d+)/i.exec(scalabilityMode)
  if (!match) return fallback
  const parsed = Number(match[1])
  return Number.isFinite(parsed) ? clampNumber(Math.round(parsed), 1, MAX_SIMULCAST_LAYERS) : fallback
}

/**
 * Resolves simulcast metadata for a mediasoup Producer. The worker decides the real producer type
 * and number of RTP streams; client-provided metadata only supplies display/bitrate hints layered
 * on top of those authoritative encodings.
 */
export function getProducerSimulcastInfo(producer: any): SimulcastVideoInfo | null {
  if (!producer) return null
  const encodings = Array.isArray(producer.rtpParameters?.encodings)
    ? producer.rtpParameters.encodings
    : []
  const isSimulcast = producer.type === 'simulcast' && encodings.length > 1

  if (!isSimulcast) {
    return {
      spatialLayers: 1,
      temporalLayers: 1,
      layers: []
    }
  }

  const spatialLayers = Math.min(MAX_SIMULCAST_LAYERS, encodings.length)
  const stored = sanitizeSimulcastVideoInfo(producer.appData?.simulcast)
  // The worker's encoding scalabilityMode is authoritative because live producer updates cannot
  // change it without renegotiation; client metadata is only a fallback.
  const encodingTemporalLayers = getTemporalLayersFromEncoding(encodings[0], 0)
  const temporalLayers = encodingTemporalLayers > 0
    ? encodingTemporalLayers
    : (stored?.temporalLayers ?? 1)

  const layers: SimulcastVideoLayer[] = []
  for (let index = 0; index < spatialLayers; index += 1) {
    const encoding = encodings[index] as Record<string, unknown> | undefined
    const storedLayer = stored?.layers[index]
    if (storedLayer) {
      layers.push(storedLayer)
      continue
    }
    layers.push({
      rid: typeof encoding?.rid === 'string' ? encoding.rid : `r${index}`,
      width: 0,
      height: 0,
      frameRate: boundedNumber(encoding?.maxFramerate, 0, 240, 0),
      scaleResolutionDownBy: boundedNumber(encoding?.scaleResolutionDownBy, 1, 16, 1),
      maxBitrate: boundedInteger(encoding?.maxBitrate, 0, MAX_VIDEO_BITRATE, 0),
      maxFramerate: boundedNumber(encoding?.maxFramerate, 0, 240, 0),
      targetBitrate: boundedInteger(encoding?.maxBitrate, 0, MAX_VIDEO_BITRATE, 0)
    })
  }

  return {
    spatialLayers,
    temporalLayers: clampNumber(Math.round(temporalLayers), 1, MAX_SIMULCAST_LAYERS),
    layers
  }
}

export type ActiveLayerConsumer = {
  producerId?: string
  closed?: boolean
  paused?: boolean
  kind?: string
  type?: string
  preferredLayers?: { spatialLayer?: number; temporalLayer?: number } | null
  currentLayers?: { spatialLayer?: number; temporalLayer?: number } | null
  appData?: Record<string, unknown>
}

/**
 * Spatial layers that actually need to be produced for a producer right now: the union of every
 * active (non-paused, non-closed) consumer's preferred spatial layer. Consumers may still request
 * any advertised layer later; the producer will be asked to start it just-in-time.
 *
 * The layer a consumer is still being sent stays on until it has switched, otherwise the picture
 * freezes until the new one starts. A consumer short of bandwidth also gets the layer below: with a
 * single layer to pick from, the SFU can only lower the frame rate, down to a slideshow.
 */
export function computeRequiredSpatialLayers(
  producerId: string,
  maxSpatial: number,
  consumers: Iterable<ActiveLayerConsumer>
): number[] {
  const safeMaxSpatial = Math.max(0, Math.round(maxSpatial))
  const required = new Set<number>()
  for (const consumer of consumers) {
    if (!consumer || consumer.closed || consumer.paused) continue
    if (consumer.producerId !== producerId) continue
    if (consumer.kind !== undefined && consumer.kind !== 'video') continue
    if (consumer.type !== undefined && consumer.type !== 'simulcast') continue
    const pref = consumer.preferredLayers?.spatialLayer
    const spatialLayer = typeof pref === 'number' && Number.isFinite(pref)
      ? clampNumber(Math.round(pref), 0, safeMaxSpatial)
      : safeMaxSpatial
    required.add(spatialLayer)
    const current = finiteNumber(consumer.currentLayers?.spatialLayer)
    if (current != null) required.add(clampNumber(Math.round(current), 0, safeMaxSpatial))
    if (consumer.appData?.bandwidthLimited !== true) continue
    if (current != null) {
      required.add(Math.max(0, Math.min(spatialLayer, Math.round(current)) - 1))
    } else {
      // Not even the lowest frame rate fits, so there is no telling which layer would.
      for (let lower = 0; lower < spatialLayer; lower += 1) required.add(lower)
    }
  }
  return Array.from(required).sort((a, b) => a - b)
}

export function clampPreferredVideoLayers(
  info: SimulcastVideoInfo | null,
  spatialLayer: number,
  temporalLayer: number | undefined
): { spatialLayer: number; temporalLayer: number } {
  const maxSpatial = Math.max(0, (info?.spatialLayers ?? 1) - 1)
  const maxTemporal = Math.max(0, (info?.temporalLayers ?? 1) - 1)
  return {
    spatialLayer: clampNumber(Math.round(spatialLayer), 0, maxSpatial),
    temporalLayer: clampNumber(Math.round(temporalLayer ?? maxTemporal), 0, maxTemporal)
  }
}

/** A layer switch passes through the lowest frame rate for a moment; only a lasting one counts. */
const BANDWIDTH_LIMITED_AFTER_MS = 300
/** Starting a layer costs the sender a key frame, so a link that dips repeatedly keeps its fallback. */
const BANDWIDTH_RECOVERED_AFTER_MS = 120_000

/**
 * Marks a consumer the SFU holds below its preferred frame rate as `appData.bandwidthLimited`.
 * `onChange` runs whenever the layers its producer has to send may have changed.
 */
export function watchConsumerBandwidth(consumer: any, onChange: () => void): { layersChanged: () => void; stop: () => void } {
  // Codecs sent without temporal layers always report 0, which is not a limitation.
  let highestTemporal = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: boolean | undefined
  const isLimited = () => {
    if (consumer.closed || consumer.paused || consumer.producerPaused) return false
    const current = consumer.currentLayers
    // Nothing is sent either because it does not fit or because the producer itself is silent.
    if (!current) return Boolean(consumer.score?.producerScores?.some((score: number) => score > 0))
    return (current.temporalLayer ?? 0) < Math.min(highestTemporal, consumer.preferredLayers?.temporalLayer ?? highestTemporal)
  }
  const stop = () => {
    clearTimeout(timer)
    timer = pending = undefined
  }
  const check = () => {
    const limited = isLimited()
    if (limited === (consumer.appData?.bandwidthLimited === true)) return stop()
    if (pending === limited) return
    stop()
    pending = limited
    timer = setTimeout(() => {
      stop()
      if (consumer.closed || isLimited() !== limited) return
      consumer.appData = { ...consumer.appData, bandwidthLimited: limited }
      onChange()
    }, limited ? BANDWIDTH_LIMITED_AFTER_MS : BANDWIDTH_RECOVERED_AFTER_MS)
    timer.unref?.()
  }
  return {
    layersChanged() {
      highestTemporal = Math.max(highestTemporal, consumer.currentLayers?.temporalLayer ?? 0)
      onChange()
      check()
    },
    stop
  }
}
