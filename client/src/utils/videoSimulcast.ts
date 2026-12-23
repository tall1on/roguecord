export type SimulcastVideoSource = 'camera' | 'screen'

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

export type SimulcastVideoEncoding = {
  rid: string
  scaleResolutionDownBy: number
  maxBitrate: number
  maxFramerate: number
  scalabilityMode: string
  active?: boolean
}

export type SimulcastVideoInfo = {
  spatialLayers: number
  temporalLayers: number
  layers: SimulcastVideoLayer[]
}

export type SimulcastPlan = {
  encodings: SimulcastVideoEncoding[]
  simulcast: SimulcastVideoInfo
  codecOptions?: Record<string, unknown>
}

export type VideoProducerOptions = {
  encodings?: Array<Record<string, unknown>> | SimulcastVideoEncoding[]
  codecOptions?: Record<string, unknown>
  simulcast?: SimulcastVideoInfo
  [key: string]: unknown
}

const SIMULCAST_SCALE_FACTORS = [4, 2, 1] as const
const SIMULCAST_MAX_BITRATE_FACTORS = [0.25, 0.6, 1] as const
const TARGET_BITS_PER_PIXEL = 0.08
const MIN_TARGET_BITRATE = 80_000
const MIN_LAYER_BITRATE = 80_000

const roundEven = (value: number) => Math.max(2, Math.round(value / 2) * 2)

const positiveNumber = (value: unknown, fallback: number) => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
)

export const buildSimulcastPlan = (params: {
  source: SimulcastVideoSource
  width: number
  height: number
  frameRate: number
  maxBitrate: number
  codecOptions?: Record<string, unknown>
}): SimulcastPlan => {
  const sourceWidth = positiveNumber(params.width, 1920)
  const sourceHeight = positiveNumber(params.height, 1080)
  const sourceFrameRate = positiveNumber(params.frameRate, 30)
  const topMaxBitrate = Math.round(positiveNumber(params.maxBitrate, 8_000_000))
  // The SFU drops to the lowest temporal layer when bandwidth dips. A third one would turn 30 FPS
  // into 7.5; with two, 60 FPS never falls below 30 and 30 only passes 15 on its way to a lower layer.
  const temporalLayers = sourceFrameRate >= 24 ? 2 : 1
  const scalabilityMode = `L1T${temporalLayers}`

  const layers: SimulcastVideoLayer[] = SIMULCAST_SCALE_FACTORS.map((scaleResolutionDownBy, index) => {
    const width = roundEven(sourceWidth / scaleResolutionDownBy)
    const height = roundEven(sourceHeight / scaleResolutionDownBy)
    const frameRate = index === 2 ? sourceFrameRate : sourceFrameRate > 30 ? 30 : sourceFrameRate
    const nominalBitrate = Math.max(
      MIN_TARGET_BITRATE,
      Math.round(width * height * frameRate * TARGET_BITS_PER_PIXEL)
    )
    const maxBitrate = index === 2
      ? topMaxBitrate
      : Math.min(
          topMaxBitrate,
          Math.max(
            MIN_LAYER_BITRATE,
            Math.min(
              Math.round(topMaxBitrate * SIMULCAST_MAX_BITRATE_FACTORS[index]),
              Math.round(nominalBitrate * 1.8)
            )
          )
        )
    return {
      rid: `r${index}`,
      width,
      height,
      frameRate,
      scaleResolutionDownBy,
      maxBitrate,
      maxFramerate: frameRate,
      targetBitrate: Math.min(maxBitrate, nominalBitrate)
    }
  })

  return {
    encodings: layers.map((layer, index) => ({
      rid: layer.rid,
      scaleResolutionDownBy: layer.scaleResolutionDownBy,
      maxBitrate: layer.maxBitrate,
      maxFramerate: layer.maxFramerate,
      scalabilityMode,
      // Start with only the preferred top layer; the SFU activates/deactivates individual layers
      // on demand as consumers request them or stop using them.
      active: index === layers.length - 1
    })),
    simulcast: {
      spatialLayers: layers.length,
      temporalLayers,
      layers
    },
    ...(params.codecOptions ? { codecOptions: params.codecOptions } : {})
  }
}

/**
 * Produces a camera or screen-share video track with simulcast. If the browser/codec rejects the
 * multi-encoding offer, retry once as a regular single-layer producer so the share still works.
 */
export const produceVideoWithSimulcast = async (
  transport: any,
  options: {
    track: MediaStreamTrack
    producerOptions?: VideoProducerOptions | null
    appData?: Record<string, unknown>
    isWanted?: () => boolean
  }
): Promise<any> => {
  const producerOptions = options.producerOptions ?? {}
  const { simulcast, encodings, codecOptions, ...rest } = producerOptions
  const appData = { ...(options.appData ?? {}) }

  if (!simulcast || !Array.isArray(encodings) || encodings.length <= 1) {
    const singleOptions: Record<string, unknown> = {
      track: options.track,
      ...rest,
      ...(encodings ? { encodings } : {}),
      ...(codecOptions ? { codecOptions } : {}),
      appData
    }
    return transport.produce(singleOptions)
  }

  const simulcastOptions: Record<string, unknown> = {
    track: options.track,
    ...rest,
    encodings,
    codecOptions,
    appData: { ...appData, simulcast }
  }
  try {
    return await transport.produce(simulcastOptions)
  } catch (error) {
    if (options.isWanted && !options.isWanted()) throw error
    const topEncoding = encodings[encodings.length - 1] as Record<string, unknown>
    const fallbackOptions: Record<string, unknown> = {
      track: options.track,
      ...rest,
      encodings: [{
        maxBitrate: topEncoding?.maxBitrate,
        maxFramerate: topEncoding?.maxFramerate
      }],
      appData
    }
    if (codecOptions) fallbackOptions.codecOptions = codecOptions
    console.warn('[WebRTC][simulcast] Simulcast produce failed; retrying as single-layer video', error)
    return transport.produce(fallbackOptions)
  }
}

/**
 * Applies a new quality plan to a live video producer without renegotiating: every simulcast
 * encoding keeps its RID/scalability mode while bitrate/FPS/scale caps follow the new preset.
 */
export const applyVideoProducerEncodingPlan = async (
  producer: any,
  plan: Pick<SimulcastPlan, 'encodings'>
): Promise<boolean> => {
  if (!producer || !Array.isArray(plan.encodings) || plan.encodings.length === 0) return false

  const sender = producer.rtpSender
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    if (typeof producer.setRtpEncodingParameters === 'function') {
      const top = plan.encodings[plan.encodings.length - 1]
      try {
        await producer.setRtpEncodingParameters({
          maxBitrate: top.maxBitrate,
          maxFramerate: top.maxFramerate
        })
        return true
      } catch (_error) {
        return false
      }
    }
    return false
  }

  const parameters = sender.getParameters()
  const currentEncodings = Array.isArray(parameters?.encodings) ? parameters.encodings : []

  if (currentEncodings.length === plan.encodings.length) {
    parameters.encodings = currentEncodings.map((encoding: Record<string, unknown>, index: number) => {
      const layer = plan.encodings[index]
      return {
        ...encoding,
        scaleResolutionDownBy: layer.scaleResolutionDownBy,
        maxBitrate: layer.maxBitrate,
        maxFramerate: layer.maxFramerate
      }
    })
    try {
      await sender.setParameters(parameters)
      return true
    } catch (_scaleError) {
      // Some browsers reject dynamic scale changes without renegotiation; bitrate/FPS updates
      // still apply because they are always allowed through RTCRtpSender.setParameters().
      const fallbackParameters = sender.getParameters()
      const fallbackEncodings = Array.isArray(fallbackParameters?.encodings) ? fallbackParameters.encodings : []
      if (fallbackEncodings.length !== plan.encodings.length) return false
      fallbackParameters.encodings = fallbackEncodings.map((encoding: Record<string, unknown>, index: number) => ({
        ...encoding,
        maxBitrate: plan.encodings[index].maxBitrate,
        maxFramerate: plan.encodings[index].maxFramerate
      }))
      try {
        await sender.setParameters(fallbackParameters)
        return true
      } catch (_error) {
        return false
      }
    }
  }

  if (currentEncodings.length === 1) {
    const top = plan.encodings[plan.encodings.length - 1]
    parameters.encodings = [{
      ...currentEncodings[0],
      maxBitrate: top.maxBitrate,
      maxFramerate: top.maxFramerate
    }]
    try {
      await sender.setParameters(parameters)
      return true
    } catch (_error) {
      return false
    }
  }

  return false
}

export const normalizeActiveSpatialLayers = (value: unknown): number[] => {
  if (!Array.isArray(value)) return []
  const layers = new Set<number>()
  for (const rawLayer of value.slice(0, 4)) {
    const layer = Number(rawLayer)
    if (Number.isInteger(layer) && layer >= 0 && layer < 4) {
      layers.add(layer)
    }
  }
  return [...layers].sort((a, b) => a - b)
}

/**
 * Enables exactly the simulcast encodings requested by the SFU (union of consumer preferred
 * layers). Disabled layers remain configured and exposed in metadata so they can be started
 * just-in-time when a receiver downgrades/upgrades to them.
 */
export const applyVideoProducerActiveLayers = async (
  producer: any,
  activeSpatialLayers: number[]
): Promise<boolean> => {
  const sender = producer?.rtpSender
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return false
  }
  const activeSet = new Set(normalizeActiveSpatialLayers(activeSpatialLayers))
  // Parameters go stale when anything else changes the sender meanwhile, so try once more.
  return await setActiveLayers(sender, activeSet) || await setActiveLayers(sender, activeSet)
}

const setActiveLayers = async (sender: any, activeSet: Set<number>): Promise<boolean> => {
  const parameters = sender.getParameters()
  const currentEncodings = Array.isArray(parameters?.encodings) ? parameters.encodings : []
  if (currentEncodings.length === 0) return false
  // Single-layer fallback producers have nothing to toggle and must stay active.
  if (currentEncodings.length === 1) return true

  let changed = false
  parameters.encodings = currentEncodings.map((encoding: Record<string, unknown>, index: number) => {
    const isActive = encoding.active !== false
    const shouldBeActive = activeSet.has(index)
    if (isActive === shouldBeActive) return encoding
    changed = true
    return { ...encoding, active: shouldBeActive }
  })
  if (!changed) return true
  try {
    await sender.setParameters(parameters)
    return true
  } catch (_error) {
    return false
  }
}

export const normalizeSimulcastVideoInfo = (value: unknown): SimulcastVideoInfo | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const rawLayers = Array.isArray(record.layers) ? record.layers : []
  const layers: SimulcastVideoLayer[] = []
  for (const rawLayer of rawLayers.slice(0, 4)) {
    if (!rawLayer || typeof rawLayer !== 'object') continue
    const layer = rawLayer as Record<string, unknown>
    const width = Number(layer.width)
    const height = Number(layer.height)
    const frameRate = Number(layer.frameRate)
    const scaleResolutionDownBy = Number(layer.scaleResolutionDownBy)
    const maxBitrate = Number(layer.maxBitrate)
    const maxFramerate = Number(layer.maxFramerate)
    const targetBitrate = Number(layer.targetBitrate)
    if (![width, height, frameRate, scaleResolutionDownBy, maxBitrate, maxFramerate, targetBitrate].every(Number.isFinite)) {
      continue
    }
    layers.push({
      rid: typeof layer.rid === 'string' ? layer.rid : `r${layers.length}`,
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
      frameRate: Math.max(0, frameRate),
      scaleResolutionDownBy: Math.max(1, scaleResolutionDownBy),
      maxBitrate: Math.max(0, Math.round(maxBitrate)),
      maxFramerate: Math.max(0, maxFramerate),
      targetBitrate: Math.max(0, Math.round(targetBitrate))
    })
  }
  const spatialLayers = layers.length > 0
    ? layers.length
    : Math.max(1, Math.min(4, Math.round(Number(record.spatialLayers) || 1)))
  const temporalLayers = Math.max(1, Math.min(4, Math.round(Number(record.temporalLayers) || 1)))
  return {
    spatialLayers,
    temporalLayers,
    layers
  }
}
