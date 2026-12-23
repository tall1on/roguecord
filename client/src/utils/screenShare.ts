export type ScreenStreamFps = 15 | 30 | 60
export type ScreenStreamResolution = 'source' | '1440p' | '1080p' | '720p' | '480p' | '4k' | '8k'

export type ScreenStreamPreference = {
  fps: ScreenStreamFps
  resolution: ScreenStreamResolution
}

export type ScreenResolutionOption = {
  value: ScreenStreamResolution
  label: string
}

/** Phone browsers have no screen capture at all. */
export const canShareScreen = typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function'

export const DEFAULT_SCREEN_STREAM_PREFERENCE: ScreenStreamPreference = {
  fps: 30,
  resolution: 'source'
}

export const SCREEN_STREAM_FPS_OPTIONS: Array<{ value: ScreenStreamFps; label: string }> = [
  { value: 15, label: '15 FPS' },
  { value: 30, label: '30 FPS' },
  { value: 60, label: '60 FPS' }
]

export const SCREEN_RESOLUTION_TARGET_HEIGHT: Record<Exclude<ScreenStreamResolution, 'source'>, number> = {
  '8k': 4320,
  '4k': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '480p': 480
}

// Highest first so the menu lists options in descending quality under "Source".
const SCREEN_RESOLUTION_OPTIONS: Array<{
  value: Exclude<ScreenStreamResolution, 'source'>
  label: string
  height: number
}> = [
  { value: '8k', label: '8K', height: SCREEN_RESOLUTION_TARGET_HEIGHT['8k'] },
  { value: '4k', label: '4K', height: SCREEN_RESOLUTION_TARGET_HEIGHT['4k'] },
  { value: '1440p', label: '1440p', height: SCREEN_RESOLUTION_TARGET_HEIGHT['1440p'] },
  { value: '1080p', label: '1080p', height: SCREEN_RESOLUTION_TARGET_HEIGHT['1080p'] },
  { value: '720p', label: '720p', height: SCREEN_RESOLUTION_TARGET_HEIGHT['720p'] },
  { value: '480p', label: '480p', height: SCREEN_RESOLUTION_TARGET_HEIGHT['480p'] }
]

/**
 * Only show explicit resolutions that are actually lower than the native shared surface.
 * A 4K share therefore offers "Source" (4K) plus 1440p/1080p/720p/480p, never a redundant 4K
 * entry that would produce the same pixels as Source.
 */
export const getScreenResolutionOptionsForSource = (nativeHeight: number): ScreenResolutionOption[] => {
  const effectiveHeight = Number.isFinite(nativeHeight) && nativeHeight > 0 ? nativeHeight : 1080
  return [
    { value: 'source', label: 'Source' },
    ...SCREEN_RESOLUTION_OPTIONS
      .filter((option) => option.height < effectiveHeight)
      .map(({ value, label }) => ({ value, label }))
  ]
}

export const normalizeScreenStreamPreferenceForSource = (
  preference: ScreenStreamPreference,
  nativeHeight: number
): ScreenStreamPreference => {
  if (preference.resolution === 'source' || !Number.isFinite(nativeHeight) || nativeHeight <= 0) {
    return preference
  }
  const targetHeight = SCREEN_RESOLUTION_TARGET_HEIGHT[preference.resolution]
  if (targetHeight != null && targetHeight >= nativeHeight) {
    return { ...preference, resolution: 'source' }
  }
  return preference
}
