import { buildSimulcastPlan, type SimulcastPlan } from './videoSimulcast'

// The browser already delivers camera frames oriented to the display, so no orientation-specific
// size is forced. The width/height caps only bound how large a frame the camera may hand over:
// without them a phone can deliver an oversized (e.g. 1080p+) frame that the canvas has to
// downscale on every tick, which is a large, avoidable CPU/GPU and battery cost. `max` leaves the
// browser free to pick the orientation-appropriate shape, so portrait and landscape both keep
// working while the canvas pipeline scales the output down to its own limit.
export const MAX_DRIVE_CAMERA_CAPTURE_SIDE = 1280

export const getDriveCameraCaptureConstraints = (): MediaStreamConstraints => ({
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    frameRate: { ideal: 20, max: 24 },
    width: { max: MAX_DRIVE_CAMERA_CAPTURE_SIDE },
    height: { max: MAX_DRIVE_CAMERA_CAPTURE_SIDE }
  }
})

export const getDriveCameraProducerOptions = () => ({
  encodings: [{ maxBitrate: 650_000, maxFramerate: 20 }],
  codecOptions: { videoGoogleStartBitrate: 350 }
})

export const getDriveCameraSimulcastProducerOptions = (
  settings?: Pick<MediaTrackSettings, 'width' | 'height'> | null
): SimulcastPlan => buildSimulcastPlan({
  source: 'camera',
  width: settings?.width || 1280,
  height: settings?.height || 720,
  frameRate: 20,
  maxBitrate: 650_000,
  codecOptions: { videoGoogleStartBitrate: 350 }
})

export type CameraStreamFps = 15 | 24 | 30 | 60
export type CameraStreamResolution = 'source' | '4k' | '1440p' | '1080p' | '720p' | '480p' | '360p'

export type CameraStreamPreference = {
  fps: CameraStreamFps
  resolution: CameraStreamResolution
}

export const DEFAULT_CAMERA_STREAM_PREFERENCE: CameraStreamPreference = {
  fps: 30,
  resolution: 'source'
}

export const CAMERA_STREAM_FPS_OPTIONS: Array<{ value: CameraStreamFps; label: string }> = [
  { value: 15, label: '15 FPS' },
  { value: 24, label: '24 FPS' },
  { value: 30, label: '30 FPS' },
  { value: 60, label: '60 FPS' }
]

export const CAMERA_STREAM_RESOLUTION_OPTIONS: Array<{ value: CameraStreamResolution; label: string }> = [
  { value: 'source', label: 'Source' },
  { value: '4k', label: '4K' },
  { value: '1440p', label: '1440p' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' },
  { value: '480p', label: '480p' },
  { value: '360p', label: '360p' }
]

const CAMERA_RESOLUTION_SHORT_SIDE: Record<Exclude<CameraStreamResolution, 'source'>, number> = {
  '4k': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
  '360p': 360
}

export const getVoiceCameraResolutionShortSide = (resolution: CameraStreamResolution): number | null => {
  if (resolution === 'source') return null
  return CAMERA_RESOLUTION_SHORT_SIDE[resolution] ?? null
}

export const getCameraResolutionOptions = (track?: MediaStreamTrack) => {
  const caps = track?.getCapabilities?.()
  const settings = track?.getSettings?.()
  const maxShortSide = caps?.width?.max && caps.height?.max
    ? Math.min(caps.width.max, caps.height.max)
    : Math.min(settings?.width || 0, settings?.height || 0)
  return CAMERA_STREAM_RESOLUTION_OPTIONS.filter(({ value }) =>
    value === 'source' || CAMERA_RESOLUTION_SHORT_SIDE[value] <= maxShortSide
  )
}

export const normalizeCameraStreamPreference = (
  value: Partial<CameraStreamPreference> | null | undefined
): CameraStreamPreference => {
  const fps = value?.fps
  const resolution = value?.resolution
  return {
    fps: CAMERA_STREAM_FPS_OPTIONS.some((option) => option.value === fps)
      ? fps as CameraStreamFps
      : DEFAULT_CAMERA_STREAM_PREFERENCE.fps,
    resolution: CAMERA_STREAM_RESOLUTION_OPTIONS.some((option) => option.value === resolution)
      ? resolution as CameraStreamResolution
      : DEFAULT_CAMERA_STREAM_PREFERENCE.resolution
  }
}

const resolveCameraTargetDimensions = (
  resolution: CameraStreamResolution,
  sourceSettings?: Pick<MediaTrackSettings, 'width' | 'height'> | null
): { width: number; height: number } => {
  const sourceWidth = sourceSettings?.width || 0
  const sourceHeight = sourceSettings?.height || 0

  if (resolution === 'source') {
    // Source keeps whatever the camera sensor offers; fall back to a typical 4K target so the
    // browser negotiates its highest mode instead of the legacy 640x480 default.
    return {
      width: sourceWidth || 3840,
      height: sourceHeight || 2160
    }
  }

  const shortSide = CAMERA_RESOLUTION_SHORT_SIDE[resolution]
  const aspect = sourceWidth > 0 && sourceHeight > 0
    ? Math.max(sourceWidth, sourceHeight) / Math.min(sourceWidth, sourceHeight)
    : 16 / 9
  const longSide = Math.max(shortSide, Math.round(shortSide * aspect))

  if (sourceHeight > sourceWidth && sourceWidth > 0) {
    return { width: shortSide, height: Math.round(shortSide * aspect) }
  }
  return { width: longSide, height: shortSide }
}

// Mirrors the screen-share producer policy: let the producer derive its bitrate ceiling from the
// actual resolution/FPS instead of hard-coding a low cap. 4K60 gets 50 Mbps of headroom for
// high-motion gameplay, 1440p60/4K30 get 30 Mbps, 1080p30-class streams get 20 Mbps, and smaller
// feeds still get a healthy 8 Mbps. Congestion control still lowers the actual send rate to fit
// the measured path.
export const getAdaptiveVideoMaxBitrate = (width: number, height: number, frameRate: number): number => {
  const pixelRate = Math.max(1, width) * Math.max(1, height) * Math.max(1, frameRate)
  if (pixelRate >= 3840 * 2160 * 60) return 50_000_000
  if (pixelRate >= 2560 * 1440 * 60 || pixelRate >= 3840 * 2160 * 30) return 30_000_000
  if (pixelRate >= 1920 * 1080 * 30) return 20_000_000
  return 8_000_000
}

// Ordinary voice-channel cameras are not limited by the low-bandwidth drive feed: prefer the
// front-facing laptop/phone camera and negotiate high quality. Resolution/FPS presets are applied
// through the right-click quality menu, and Source defaults to the highest camera mode available.
export const getVoiceCameraCaptureConstraints = (
  preference: CameraStreamPreference = DEFAULT_CAMERA_STREAM_PREFERENCE
): MediaStreamConstraints => {
  const target = resolveCameraTargetDimensions(preference.resolution)
  return {
    audio: false,
    video: {
      facingMode: { ideal: 'user' },
      frameRate: { ideal: preference.fps },
      width: { ideal: target.width },
      height: { ideal: target.height }
    }
  }
}

export const getVoiceCameraProducerOptions = (
  preference: CameraStreamPreference = DEFAULT_CAMERA_STREAM_PREFERENCE,
  sourceSettings?: Pick<MediaTrackSettings, 'width' | 'height'> | null
) => {
  const target = resolveCameraTargetDimensions(preference.resolution, sourceSettings)
  return {
    encodings: [{
      maxBitrate: getAdaptiveVideoMaxBitrate(target.width, target.height, preference.fps),
      maxFramerate: preference.fps
    }]
  }
}

export const getVoiceCameraSimulcastProducerOptions = (
  preference: CameraStreamPreference = DEFAULT_CAMERA_STREAM_PREFERENCE,
  sourceSettings?: Pick<MediaTrackSettings, 'width' | 'height'> | null
): SimulcastPlan => {
  const target = resolveCameraTargetDimensions(preference.resolution, sourceSettings)
  return buildSimulcastPlan({
    source: 'camera',
    width: target.width,
    height: target.height,
    frameRate: preference.fps,
    maxBitrate: getAdaptiveVideoMaxBitrate(target.width, target.height, preference.fps)
  })
}

const tryApplyCameraConstraints = async (track: MediaStreamTrack, constraints: MediaTrackConstraints): Promise<boolean> => {
  try {
    await track.applyConstraints(constraints)
    return true
  } catch (_error) {
    return false
  }
}

/**
 * Applies a right-click quality preference to the raw camera track. Falls back progressively so
 * devices that cannot honour a preset (for example a 720p webcam asked for 4K, or a 30 fps camera
 * asked for 60 fps) still get the closest supported mode instead of reverting to defaults.
 */
export const applyVoiceCameraTrackPreference = async (
  track: MediaStreamTrack,
  preference: CameraStreamPreference
): Promise<void> => {
  if (typeof track.applyConstraints !== 'function') return
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : {}
  const target = resolveCameraTargetDimensions(preference.resolution, settings)
  const capabilities = typeof track.getCapabilities === 'function'
    ? track.getCapabilities() as MediaTrackCapabilities & { width?: { max?: number }; height?: { max?: number } }
    : null

  let resolutionConstraints: MediaTrackConstraints = {}
  if (preference.resolution === 'source') {
    const maxWidth = capabilities?.width?.max
    const maxHeight = capabilities?.height?.max
    resolutionConstraints = maxWidth && maxHeight
      ? { width: { ideal: maxWidth }, height: { ideal: maxHeight } }
      : { width: { ideal: target.width }, height: { ideal: target.height } }
  } else {
    resolutionConstraints = {
      width: { ideal: target.width, max: target.width },
      height: { ideal: target.height, max: target.height }
    }
  }

  if (await tryApplyCameraConstraints(track, {
    ...resolutionConstraints,
    frameRate: { ideal: preference.fps, max: preference.fps }
  })) return

  if (await tryApplyCameraConstraints(track, {
    ...resolutionConstraints,
    frameRate: { ideal: preference.fps }
  })) return

  if (await tryApplyCameraConstraints(track, {
    width: { ideal: target.width },
    height: { ideal: target.height },
    frameRate: { ideal: preference.fps }
  })) return

  if (await tryApplyCameraConstraints(track, {
    frameRate: { ideal: preference.fps, max: preference.fps }
  })) return

  if (await tryApplyCameraConstraints(track, {
    frameRate: { ideal: preference.fps }
  })) return

  await tryApplyCameraConstraints(track, {})
}
