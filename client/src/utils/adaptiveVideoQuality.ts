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
  /** Samples in a row, 2 s each, so that a single hiccup never costs quality. */
  downgradeStreak: 2,
  cpuDowngradeStreak: 3,
  dropRatio: 0.15,
  severeDropRatio: 0.35,
  healthyDropRatio: 0.05,
  /** Lowering the picture must cut dropped frames at least this much, or decoding was not the cause. */
  usefulDropImprovement: 0.7,
  lossPercent: 5,
  severeLossPercent: 15,
  healthyLossPercent: 3,
  freezeStrainMs: 600,
  healthyFreezeMs: 300,
  /** Freezes and drops right after a layer switch come from the switch itself. */
  settleMs: 3000,
  maxSampleGapMs: 4500,
  upgradeWaitMs: 6000,
  maxUpgradeWaitMs: 60_000,
  /** An upgrade that strains again within this time doubles the wait before the next one. */
  upgradeTrialMs: 20_000,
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
 * It only ever gives up pixels: a sharp slideshow is worse than a softer moving picture.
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
  private severeStreak = 0
  private lastEvaluatedAt: number | null = null
  private layerSwitched = false
  private settleUntil = 0
  private lastUpgradeAt: number | null = null
  private upgradeWaitMs: number = ADAPTIVE_VIDEO_TUNING.upgradeWaitMs
  /** Layer that worked before the current trouble, to return to in one go. */
  private spatialBeforeStrain: number | null = null
  private dropRatioBeforeDowngrade: number | null = null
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
    this.preferredTemporal = maxTemporal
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
    const actual = clamp(Math.round(spatial), 0, maxSpatial)
    if (actual !== this.actualSpatial) this.layerSwitched = true
    this.actualSpatial = actual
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
    // Never stretch a smaller encoding while a larger one exists. A contained video fills
    // only one axis, so covering either one covers every pixel it is shown on.
    const index = this.info.layers.findIndex(layer => layer.width && layer.height &&
      (layer.width >= Math.floor(viewport.width) || layer.height >= Math.floor(viewport.height)))
    return index < 0 ? highest : index
  }

  limitToViewport(viewport: AdaptiveVideoInput['viewport']): AdaptiveVideoDecision | null {
    const limit = this.viewportLimit(viewport)
    const previousSpatial = this.preferredSpatial
    if (previousSpatial <= limit) return null
    this.spatialBeforeViewport ??= previousSpatial
    this.preferredSpatial = limit
    this.resetStreaks()
    return this.decision(previousSpatial, 'viewport')
  }

  private resetStreaks() {
    this.goodStreak = this.badStreak = this.severeStreak = 0
  }

  private decision(previousSpatial: number, reason: AdaptiveVideoDecision['reason']): AdaptiveVideoDecision {
    return { ...this.preferredLayers, previousSpatial, previousTemporal: this.preferredTemporal, reason }
  }

  /** The best layer up to `target` that the known capacity can carry. */
  private highestAffordable(target: number, capacity: number | null): number {
    let layer = target
    while (layer > this.preferredSpatial && capacity != null
      && capacity < (this.info.layers[layer]?.targetBitrate ?? 0) * ADAPTIVE_VIDEO_TUNING.upgradeHeadroom) layer--
    return layer
  }

  /** A view that grew gets its layer back at once: the network was not why it was lowered. */
  private restoreFromViewport(input: AdaptiveVideoInput, capacity: number | null): AdaptiveVideoDecision | null {
    if (this.spatialBeforeViewport == null) return null
    const previousSpatial = this.preferredSpatial
    const target = Math.min(this.spatialBeforeViewport, this.info.spatialLayers - 1)
    const next = this.highestAffordable(Math.min(target, this.viewportLimit(input.viewport)), capacity)
    if (next <= previousSpatial) return null
    if (next === target) this.spatialBeforeViewport = null
    this.preferredSpatial = next
    this.lastChangeAt = input.now
    this.resetStreaks()
    return this.decision(previousSpatial, 'viewport')
  }

  /** Whether freezes and drops can be blamed on something other than a layer switch or a background tab. */
  private updateSettling(input: AdaptiveVideoInput): boolean {
    const gap = this.lastEvaluatedAt != null && input.now - this.lastEvaluatedAt > ADAPTIVE_VIDEO_TUNING.maxSampleGapMs
    this.lastEvaluatedAt = input.now
    if (this.layerSwitched || gap || input.hidden) this.settleUntil = input.now + ADAPTIVE_VIDEO_TUNING.settleMs
    this.layerSwitched = false
    return !input.hidden && input.now < this.settleUntil
  }

  private lower(now: number, steps: number, actualSpatial: number, reason: 'cpu' | 'bandwidth'): AdaptiveVideoDecision | null {
    const previousSpatial = this.preferredSpatial
    this.resetStreaks()
    if (previousSpatial === 0) return null

    let upgradeFailed = false
    if (this.lastUpgradeAt != null) {
      upgradeFailed = now - this.lastUpgradeAt < ADAPTIVE_VIDEO_TUNING.upgradeTrialMs
      this.upgradeWaitMs = upgradeFailed
        ? Math.min(this.upgradeWaitMs * 2, ADAPTIVE_VIDEO_TUNING.maxUpgradeWaitMs)
        : ADAPTIVE_VIDEO_TUNING.upgradeWaitMs
      this.lastUpgradeAt = null
    }
    // Jumping back is for passing trouble; after a failed try go up one layer at a time.
    this.spatialBeforeStrain = upgradeFailed ? null : Math.max(this.spatialBeforeStrain ?? 0, previousSpatial)
    this.spatialBeforeViewport = null
    this.preferredSpatial = Math.max(0, Math.min(previousSpatial - steps, actualSpatial))
    this.lastChangeAt = now
    return this.decision(previousSpatial, reason)
  }

  evaluate(input: AdaptiveVideoInput): AdaptiveVideoDecision | null {
    const maxSpatial = Math.max(0, this.info.spatialLayers - 1)
    this.preferredSpatial = clamp(this.preferredSpatial, 0, maxSpatial)

    if (this.info.spatialLayers <= 1) return null

    const packetsReceivedDelta = this.diffCounter('packetsReceived', input.packetsReceived)
    const packetsLostDelta = this.updatePacketsLostCounter(input.packetsLost)
    const framesDecodedDelta = this.diffCounter('framesDecoded', input.framesDecoded)
    const framesDroppedDelta = this.diffCounter('framesDropped', input.framesDropped)
    const freezeDurationDelta = this.diffCounter('totalFreezesDurationMs', input.totalFreezesDurationMs)
    const settling = this.updateSettling(input)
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

    const dropRatio = playbackDropRatio == null && statsDropRatio == null
      ? null
      : Math.max(playbackDropRatio ?? 0, statsDropRatio ?? 0)

    const quiet = input.hidden || settling
    const observedActualSpatial = this.actualSpatial
      ?? this.inferActualSpatial(input.frameWidth, input.frameHeight)
      ?? this.preferredSpatial
    const actualSpatial = clamp(observedActualSpatial, 0, maxSpatial)
    const activeLayer = this.info.layers.length > 0
      ? this.info.layers[clamp(actualSpatial, 0, this.info.layers.length - 1)]
      : null
    const currentBitrate = input.bitrateBps != null && input.bitrateBps > 0 ? input.bitrateBps : null

    const cpuStrain = !quiet && dropRatio != null && dropRatio >= ADAPTIVE_VIDEO_TUNING.dropRatio

    const lossStrain = lossPercent != null && lossPercent >= ADAPTIVE_VIDEO_TUNING.lossPercent
    const severeLoss = lossPercent != null && lossPercent >= ADAPTIVE_VIDEO_TUNING.severeLossPercent
    // The browser counts the pause between two changes of a shared screen as a freeze, and a
    // stray lost packet does not make it one.
    const freezesCount = !input.screen
      || (lossPercent != null && lossPercent >= ADAPTIVE_VIDEO_TUNING.healthyLossPercent)
    const freezeStrain = !quiet && freezesCount
      && freezeDurationDelta != null
      && freezeDurationDelta >= ADAPTIVE_VIDEO_TUNING.freezeStrainMs

    let bandwidthStarved = false
    let severeBandwidthStarved = false
    if (capacity != null && activeLayer && activeLayer.targetBitrate > 0) {
      const referenceBitrate = currentBitrate ?? activeLayer.targetBitrate * 0.5
      // An estimate follows what arrives, which for a calm screen is far below the layer's target.
      const targetBitrate = input.screen ? 0 : activeLayer.targetBitrate
      const starvedThreshold = Math.max(
        referenceBitrate * ADAPTIVE_VIDEO_TUNING.bandwidthStarvedRatio,
        targetBitrate * ADAPTIVE_VIDEO_TUNING.minimumTargetFactor
      )
      const severeThreshold = Math.max(
        referenceBitrate * ADAPTIVE_VIDEO_TUNING.severeBandwidthStarvedRatio,
        targetBitrate * ADAPTIVE_VIDEO_TUNING.severeMinimumTargetFactor
      )
      bandwidthStarved = capacity < starvedThreshold
      severeBandwidthStarved = capacity < severeThreshold
    }

    const networkStrain = lossStrain || freezeStrain || bandwidthStarved
    const severeNetworkStrain = severeLoss
      || (freezeStrain && freezeDurationDelta != null && freezeDurationDelta >= ADAPTIVE_VIDEO_TUNING.freezeStrainMs * 2)
      || severeBandwidthStarved

    if (networkStrain || cpuStrain) {
      this.goodStreak = 0
      const severe = networkStrain
        ? severeNetworkStrain
        : dropRatio != null && dropRatio >= ADAPTIVE_VIDEO_TUNING.severeDropRatio
      this.badStreak += 1
      this.severeStreak = severe ? this.severeStreak + 1 : 0
      const requiredStreak = networkStrain
        ? ADAPTIVE_VIDEO_TUNING.downgradeStreak
        : ADAPTIVE_VIDEO_TUNING.cpuDowngradeStreak
      if (this.badStreak < requiredStreak) return null
      const steps = this.severeStreak >= requiredStreak ? 2 : 1
      if (networkStrain) return this.lower(input.now, steps, actualSpatial, 'bandwidth')

      // A covered window or a busy display drops frames of any size, so fewer pixels do not help.
      if (this.dropRatioBeforeDowngrade != null && dropRatio != null
        && dropRatio > this.dropRatioBeforeDowngrade * ADAPTIVE_VIDEO_TUNING.usefulDropImprovement) {
        this.resetStreaks()
        return null
      }
      this.dropRatioBeforeDowngrade = dropRatio
      return this.lower(input.now, steps, actualSpatial, 'cpu')
    }
    if (settling) return null

    this.badStreak = this.severeStreak = 0
    // Too few packets for a ratio still tell something when none of them went missing.
    const healthyLoss = lossPercent != null
      ? lossPercent < ADAPTIVE_VIDEO_TUNING.healthyLossPercent
      : packetsLostDelta === 0 && (Boolean(input.screen) || (packetsReceivedDelta ?? 0) > 0)
    const healthyDrops = input.hidden || dropRatio == null || dropRatio < ADAPTIVE_VIDEO_TUNING.healthyDropRatio
    const healthyFreezes = !freezesCount || freezeDurationDelta == null
      || freezeDurationDelta < ADAPTIVE_VIDEO_TUNING.healthyFreezeMs
    if (!healthyLoss || !healthyDrops || !healthyFreezes) {
      this.goodStreak = 0
      return null
    }

    this.goodStreak += 1
    if (input.now - this.lastChangeAt < this.upgradeWaitMs) return null
    if (this.goodStreak < ADAPTIVE_VIDEO_TUNING.upgradeGoodStreak) return null

    const previousSpatial = this.preferredSpatial
    const nextSpatial = this.highestAffordable(
      Math.min(this.viewportLimit(input.viewport), Math.max(previousSpatial + 1, this.spatialBeforeStrain ?? 0)),
      capacity
    )
    if (nextSpatial <= previousSpatial) return null
    this.preferredSpatial = nextSpatial
    this.spatialBeforeStrain = null
    this.dropRatioBeforeDowngrade = null
    this.lastChangeAt = this.lastUpgradeAt = input.now
    this.resetStreaks()
    return this.decision(previousSpatial, 'upgrade')
  }
}
