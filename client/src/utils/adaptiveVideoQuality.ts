import type { SimulcastVideoInfo } from './videoSimulcast'

export type AdaptiveVideoInput = {
  now: number
  capacityBps: number | null
  receiverEstimatedMaxBitrateBps: number | null
  bitrateBps: number | null
  jitterMs: number | null
  packetsReceived: number | null
  packetsLost: number | null
  framesDecoded: number | null
  framesDropped: number | null
  totalFreezesDurationMs: number | null
  frameWidth: number | null
  frameHeight: number | null
  framesPerSecond: number | null
  playbackFramesDelta: number | null
  playbackDroppedDelta: number | null
  hidden: boolean
  /** A shared screen sends almost nothing while it does not change, which says nothing about the network. */
  screen?: boolean
  viewport?: { width: number; height: number }
}

export type AdaptiveVideoDecision = {
  spatialLayer: number
  temporalLayer: number
  previousSpatial: number
  previousTemporal: number
  reason: 'cpu' | 'bandwidth' | 'upgrade' | 'viewport'
}

export const ADAPTIVE_VIDEO_TUNING = {
  downgradeStreak: 2,
  cpuDropRatio: 0.08,
  severeCpuDropRatio: 0.25,
  statsDropRatio: 0.06,
  severeStatsDropRatio: 0.18,
  lossPercent: 5,
  severeLossPercent: 15,
  healthyLossPercent: 1.5,
  healthyDropRatio: 0.02,
  freezeStrainMs: 600,
  downgradeCooldownMs: 1000,
  upgradeCooldownMs: 8000,
  upgradeGoodStreak: 3,
  upgradeHeadroom: 1.25,
  bandwidthStarvedRatio: 0.85,
  severeBandwidthStarvedRatio: 0.5,
  minimumTargetFactor: 0.15,
  severeMinimumTargetFactor: 0.08
} as const

type CounterKey = 'packetsReceived' | 'packetsLost' | 'framesDecoded' | 'framesDropped' | 'totalFreezesDurationMs'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const asFiniteNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
)

const minPositive = (a: number | null, b: number | null): number | null => {
  const values = [a, b].filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0)
  return values.length > 0 ? Math.min(...values) : null
}

/**
 * Per-video-consumer receiver-side controller. It watches network health (loss, freezes,
 * receiver bandwidth estimates) and local decode/display drops (CPU limit), then asks the SFU
 * for a lower or higher simulcast spatial layer with hysteresis so quality does not flap.
 */
export class AdaptiveVideoQualityController {
  readonly consumerId: string
  private info: SimulcastVideoInfo
  private preferredSpatial: number
  private preferredTemporal: number
  private actualSpatial: number | null = null
  private lastChangeAt = 0
  private goodStreak = 0
  private badStreak = 0
  /** Layer in use before a small view made it pointless. */
  private spatialBeforeViewport: number | null = null
  private previousCounters: Record<CounterKey, number | null> = {
    packetsReceived: null,
    packetsLost: null,
    framesDecoded: null,
    framesDropped: null,
    totalFreezesDurationMs: null
  }

  constructor(consumerId: string, info: SimulcastVideoInfo) {
    this.consumerId = consumerId
    this.info = this.normalizeInfo(info)
    this.preferredSpatial = Math.max(0, this.info.spatialLayers - 1)
    this.preferredTemporal = Math.max(0, this.info.temporalLayers - 1)
  }

  private normalizeInfo(info: SimulcastVideoInfo): SimulcastVideoInfo {
    const layers = Array.isArray(info?.layers) ? info.layers : []
    const spatialLayers = layers.length > 0
      ? Math.max(1, layers.length)
      : Math.max(1, Math.round(Number(info?.spatialLayers) || 1))
    const temporalLayers = Math.max(1, Math.round(Number(info?.temporalLayers) || 1))
    return {
      spatialLayers,
      temporalLayers,
      layers
    }
  }

  get preferredLayers(): { spatialLayer: number; temporalLayer: number } {
    return {
      spatialLayer: this.preferredSpatial,
      temporalLayer: this.preferredTemporal
    }
  }

  get currentInfo(): SimulcastVideoInfo {
    return {
      spatialLayers: this.info.spatialLayers,
      temporalLayers: this.info.temporalLayers,
      layers: [...this.info.layers]
    }
  }

  updateInfo(info: SimulcastVideoInfo): void {
    this.info = this.normalizeInfo(info)
    const maxSpatial = Math.max(0, this.info.spatialLayers - 1)
    const maxTemporal = Math.max(0, this.info.temporalLayers - 1)
    this.preferredSpatial = clamp(this.preferredSpatial, 0, maxSpatial)
    this.preferredTemporal = clamp(this.preferredTemporal, 0, maxTemporal)
    if (this.actualSpatial != null) {
      this.actualSpatial = clamp(this.actualSpatial, 0, maxSpatial)
    }
  }

  setActualLayers(layers: { spatialLayer?: unknown; temporalLayer?: unknown; spatial?: unknown; temporal?: unknown } | null): void {
    if (!layers) {
      this.actualSpatial = null
      return
    }
    const spatial = asFiniteNumber(layers.spatialLayer ?? layers.spatial)
    if (spatial == null) return
    const maxSpatial = Math.max(0, this.info.spatialLayers - 1)
    this.actualSpatial = clamp(Math.round(spatial), 0, maxSpatial)
  }

  private diffCounter(key: CounterKey, value: number | null): number | null {
    if (value == null || !Number.isFinite(value)) return null
    const previous = this.previousCounters[key]
    if (previous == null) {
      this.previousCounters[key] = value
      return null
    }
    if (value < previous) {
      this.previousCounters[key] = value
      return null
    }
    this.previousCounters[key] = value
    return value - previous
  }

  private updatePacketsLostCounter(value: number | null): number | null {
    if (value == null || !Number.isFinite(value)) return null
    const previous = this.previousCounters.packetsLost
    if (previous == null) {
      this.previousCounters.packetsLost = value
      return null
    }
    this.previousCounters.packetsLost = value
    // Remote stats may report a negative packet loss count (late packets recovered); a decrease
    // must not cancel out loss seen in the current interval.
    return value >= previous ? value - previous : 0
  }

  private inferActualSpatial(width: number | null, height: number | null): number | null {
    if (width == null || height == null || width <= 0 || height <= 0 || this.info.layers.length === 0) {
      return null
    }
    const observedArea = width * height
    let bestIndex: number | null = null
    let bestDifference = Number.POSITIVE_INFINITY
    this.info.layers.forEach((layer, index) => {
      if (!layer.width || !layer.height) return
      const difference = Math.abs(Math.log(observedArea / (layer.width * layer.height)))
      if (difference < bestDifference) {
        bestDifference = difference
        bestIndex = index
      }
    })
    if (bestIndex == null) return null
    return clamp(bestIndex, 0, Math.max(0, this.info.spatialLayers - 1))
  }

  private viewportLimit(viewport: AdaptiveVideoInput['viewport']): number {
    const highest = this.info.spatialLayers - 1
    if (!viewport || !(viewport.width > 0 && viewport.height > 0)) return highest
    // A contained video fills only one axis. Allow modest upscaling rather than
    // jumping to a much larger encoding for a few extra pixels.
    const index = this.info.layers.findIndex(layer => layer.width && layer.height &&
      (layer.width * 1.15 >= viewport.width || layer.height * 1.15 >= viewport.height))
    return index < 0 ? highest : index
  }

  limitToViewport(viewport: AdaptiveVideoInput['viewport']): AdaptiveVideoDecision | null {
    const limit = this.viewportLimit(viewport)
    const previousSpatial = this.preferredSpatial
    if (previousSpatial <= limit) return null
    this.spatialBeforeViewport ??= previousSpatial
    this.preferredSpatial = limit
    this.goodStreak = this.badStreak = 0
    return { ...this.preferredLayers, previousSpatial, previousTemporal: this.preferredTemporal, reason: 'viewport' }
  }

  /** A view that grew gets its layer back at once: the network was not why it was lowered. */
  private restoreFromViewport(input: AdaptiveVideoInput, capacity: number | null): AdaptiveVideoDecision | null {
    if (this.spatialBeforeViewport == null) return null
    const previousSpatial = this.preferredSpatial
    const target = Math.min(this.spatialBeforeViewport, this.info.spatialLayers - 1)
    let next = Math.min(target, this.viewportLimit(input.viewport))
    while (next > previousSpatial && capacity != null
      && capacity < (this.info.layers[next]?.targetBitrate ?? 0) * ADAPTIVE_VIDEO_TUNING.upgradeHeadroom) next--
    if (next <= previousSpatial) return null
    if (next === target) this.spatialBeforeViewport = null
    this.preferredSpatial = next
    this.lastChangeAt = input.now
    this.goodStreak = this.badStreak = 0
    return { ...this.preferredLayers, previousSpatial, previousTemporal: this.preferredTemporal, reason: 'viewport' }
  }

  evaluate(input: AdaptiveVideoInput): AdaptiveVideoDecision | null {
    const maxSpatial = Math.max(0, this.info.spatialLayers - 1)
    const maxTemporal = Math.max(0, this.info.temporalLayers - 1)
    this.preferredSpatial = clamp(this.preferredSpatial, 0, maxSpatial)
    this.preferredTemporal = clamp(this.preferredTemporal, 0, maxTemporal)

    if (this.info.spatialLayers <= 1) return null

    const packetsReceivedDelta = this.diffCounter('packetsReceived', input.packetsReceived)
    const packetsLostDelta = this.updatePacketsLostCounter(input.packetsLost)
    const framesDecodedDelta = this.diffCounter('framesDecoded', input.framesDecoded)
    const framesDroppedDelta = this.diffCounter('framesDropped', input.framesDropped)
    const freezeDurationDelta = this.diffCounter('totalFreezesDurationMs', input.totalFreezesDurationMs)
    const resized = this.limitToViewport(input.viewport)
    if (resized) return resized
    const capacity = minPositive(input.capacityBps, input.receiverEstimatedMaxBitrateBps)
    const restored = this.restoreFromViewport(input, capacity)
    if (restored) return restored

    const hasFreshNetworkCounters = packetsReceivedDelta != null || framesDecodedDelta != null || freezeDurationDelta != null
    const hasFreshPlayback = input.playbackFramesDelta != null
    if (!hasFreshNetworkCounters && !hasFreshPlayback) return null

    const packetsTotal = packetsReceivedDelta != null && packetsLostDelta != null
      ? packetsReceivedDelta + packetsLostDelta
      : 0
    const lossPercent = packetsTotal >= 20 && packetsLostDelta != null
      ? (packetsLostDelta / packetsTotal) * 100
      : null

    const framesTotal = framesDecodedDelta != null && framesDroppedDelta != null
      ? framesDecodedDelta + framesDroppedDelta
      : 0
    const statsDropRatio = framesTotal >= 10 && framesDroppedDelta != null
      ? framesDroppedDelta / framesTotal
      : null

    const playbackFrames = input.playbackFramesDelta != null && input.playbackFramesDelta >= 0
      ? input.playbackFramesDelta
      : null
    const playbackDropped = input.playbackDroppedDelta != null && input.playbackDroppedDelta >= 0
      ? input.playbackDroppedDelta
      : null
    const playbackDropRatio = playbackFrames != null && playbackDropped != null && playbackFrames >= 10
      ? playbackDropped / playbackFrames
      : null

    const hidden = Boolean(input.hidden)
    const observedActualSpatial = this.actualSpatial
      ?? this.inferActualSpatial(input.frameWidth, input.frameHeight)
      ?? this.preferredSpatial
    const actualSpatial = clamp(observedActualSpatial, 0, maxSpatial)
    const activeLayer = this.info.layers.length > 0
      ? this.info.layers[clamp(actualSpatial, 0, this.info.layers.length - 1)]
      : null
    const currentBitrate = input.bitrateBps != null && input.bitrateBps > 0 ? input.bitrateBps : null

    const cpuStrain = !hidden && (
      (playbackDropRatio != null && playbackDropRatio >= ADAPTIVE_VIDEO_TUNING.cpuDropRatio)
      || (statsDropRatio != null && statsDropRatio >= ADAPTIVE_VIDEO_TUNING.statsDropRatio)
    )
    const severeCpuStrain = !hidden && (
      (playbackDropRatio != null && playbackDropRatio >= ADAPTIVE_VIDEO_TUNING.severeCpuDropRatio)
      || (statsDropRatio != null && statsDropRatio >= ADAPTIVE_VIDEO_TUNING.severeStatsDropRatio)
    )

    const lossStrain = lossPercent != null && lossPercent >= ADAPTIVE_VIDEO_TUNING.lossPercent
    const severeLoss = lossPercent != null && lossPercent >= ADAPTIVE_VIDEO_TUNING.severeLossPercent
    // The browser counts the pause between two changes of a shared screen as a freeze.
    const freezesCount = !input.screen || (packetsLostDelta ?? 0) > 0
    const freezeStrain = !hidden && freezesCount
      && freezeDurationDelta != null
      && freezeDurationDelta >= ADAPTIVE_VIDEO_TUNING.freezeStrainMs

    let bandwidthStarved = false
    let severeBandwidthStarved = false
    if (capacity != null && activeLayer && activeLayer.targetBitrate > 0) {
      const referenceBitrate = currentBitrate ?? activeLayer.targetBitrate * 0.5
      const starvedThreshold = Math.max(
        referenceBitrate * ADAPTIVE_VIDEO_TUNING.bandwidthStarvedRatio,
        activeLayer.targetBitrate * ADAPTIVE_VIDEO_TUNING.minimumTargetFactor
      )
      const severeThreshold = Math.max(
        referenceBitrate * ADAPTIVE_VIDEO_TUNING.severeBandwidthStarvedRatio,
        activeLayer.targetBitrate * ADAPTIVE_VIDEO_TUNING.severeMinimumTargetFactor
      )
      bandwidthStarved = capacity < starvedThreshold
      severeBandwidthStarved = capacity < severeThreshold
    }

    const networkStrain = lossStrain || freezeStrain || bandwidthStarved
    const severeNetworkStrain = severeLoss
      || (freezeStrain && freezeDurationDelta != null && freezeDurationDelta >= ADAPTIVE_VIDEO_TUNING.freezeStrainMs * 2)
      || severeBandwidthStarved
    const strain = cpuStrain || networkStrain

    if (strain) {
      this.goodStreak = 0
      const reason: 'cpu' | 'bandwidth' = severeCpuStrain && !severeNetworkStrain
        ? 'cpu'
        : networkStrain
          ? 'bandwidth'
          : 'cpu'
      const severe = reason === 'cpu' ? severeCpuStrain : severeNetworkStrain
      this.badStreak = severe
        ? Math.max(this.badStreak + 1, ADAPTIVE_VIDEO_TUNING.downgradeStreak)
        : this.badStreak + 1
      if (this.badStreak < ADAPTIVE_VIDEO_TUNING.downgradeStreak) return null
      if (input.now - this.lastChangeAt < ADAPTIVE_VIDEO_TUNING.downgradeCooldownMs) return null

      const steps = severe ? 2 : 1
      const previousSpatial = this.preferredSpatial
      const previousTemporal = this.preferredTemporal
      let nextSpatial = previousSpatial
      let nextTemporal = previousTemporal

      if (previousSpatial > 0) {
        nextSpatial = Math.max(0, Math.min(previousSpatial - steps, actualSpatial))
      } else if (previousTemporal > 0) {
        nextTemporal = Math.max(0, previousTemporal - (severe ? 2 : 1))
      }

      if (nextSpatial === previousSpatial && nextTemporal === previousTemporal) {
        this.badStreak = 0
        return null
      }

      this.spatialBeforeViewport = null
      this.preferredSpatial = nextSpatial
      this.preferredTemporal = nextTemporal
      this.actualSpatial = Math.min(actualSpatial, nextSpatial)
      this.lastChangeAt = input.now
      this.badStreak = 0
      this.goodStreak = 0
      return {
        spatialLayer: nextSpatial,
        temporalLayer: nextTemporal,
        previousSpatial,
        previousTemporal,
        reason
      }
    }

    this.badStreak = 0
    const healthyLoss = lossPercent != null
      ? lossPercent < ADAPTIVE_VIDEO_TUNING.healthyLossPercent
      : Boolean(input.screen) && packetsLostDelta === 0
    const healthyDrops = (playbackDropRatio == null || playbackDropRatio < ADAPTIVE_VIDEO_TUNING.healthyDropRatio)
      && (statsDropRatio == null || statsDropRatio < ADAPTIVE_VIDEO_TUNING.healthyDropRatio)
    const healthyFreezes = !freezesCount || freezeDurationDelta == null || freezeDurationDelta <= 0
    if (!healthyLoss || !healthyDrops || !healthyFreezes) {
      this.goodStreak = 0
      return null
    }

    this.goodStreak += 1
    if (input.now - this.lastChangeAt < ADAPTIVE_VIDEO_TUNING.upgradeCooldownMs) return null
    if (this.goodStreak < ADAPTIVE_VIDEO_TUNING.upgradeGoodStreak) return null

    const previousSpatial = this.preferredSpatial
    const previousTemporal = this.preferredTemporal

    if (previousSpatial < this.viewportLimit(input.viewport)) {
      const nextLayer = this.info.layers[previousSpatial + 1]
      if (capacity != null && nextLayer && nextLayer.targetBitrate > 0
        && capacity < nextLayer.targetBitrate * ADAPTIVE_VIDEO_TUNING.upgradeHeadroom) {
        return null
      }
      const nextSpatial = previousSpatial + 1
      this.preferredSpatial = nextSpatial
      this.actualSpatial = Math.max(actualSpatial, nextSpatial)
      this.lastChangeAt = input.now
      this.goodStreak = 0
      return {
        spatialLayer: nextSpatial,
        temporalLayer: previousTemporal,
        previousSpatial,
        previousTemporal,
        reason: 'upgrade'
      }
    }

    if (previousTemporal < maxTemporal) {
      const currentLayer = this.info.layers[clamp(previousSpatial, 0, Math.max(0, this.info.layers.length - 1))]
      if (capacity != null && currentLayer && currentLayer.targetBitrate > 0
        && capacity < currentLayer.targetBitrate * ADAPTIVE_VIDEO_TUNING.upgradeHeadroom) {
        return null
      }
      const nextTemporal = previousTemporal + 1
      this.preferredTemporal = nextTemporal
      this.lastChangeAt = input.now
      this.goodStreak = 0
      return {
        spatialLayer: previousSpatial,
        temporalLayer: nextTemporal,
        previousSpatial,
        previousTemporal,
        reason: 'upgrade'
      }
    }

    return null
  }
}
