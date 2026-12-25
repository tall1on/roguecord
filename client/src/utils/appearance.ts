import { ref, watchEffect } from 'vue'
import { hexToOklch } from './color'
import { storedRef } from './preferences'

export type Theme = 'dark' | 'light' | 'system'
export const TEXT_SIZES = [90, 100, 110, 125] as const

export const theme = storedRef<Theme>('settings:theme', 'dark')
/** A colour like `#4f46e5`, or empty for the one of the app. */
export const accentColor = storedRef('settings:accent', '')
export const compactMessages = storedRef('settings:compactMessages', false)
/** In percent. */
export const textSize = storedRef<number>('settings:textSize', 100)
export const reducedMotion = storedRef('settings:reducedMotion', false)

const useSystem = (query: string) => {
  const media = window.matchMedia(query)
  const matches = ref(media.matches)
  // Safari 13 has no events of this kind, and keeps what it started with.
  media.addEventListener?.('change', (event) => { matches.value = event.matches })
  return matches
}

/** The chroma of the most colourful indigo, which the palette is made from. */
const INDIGO_CHROMA = 0.262

/** Keeps <html> up to date, where `theme.css` reads it. Call it before the app shows. */
export const applyAppearance = () => {
  const root = document.documentElement
  const systemLight = useSystem('(prefers-color-scheme: light)')
  const systemReduced = useSystem('(prefers-reduced-motion: reduce)')
  const set = (name: string, value: string | null) => value === null ? root.removeAttribute(name) : root.setAttribute(name, value)

  watchEffect(() => {
    set('data-theme', theme.value === 'light' || (theme.value === 'system' && systemLight.value) ? 'light' : 'dark')
    set('data-density', compactMessages.value ? 'compact' : null)
    set('data-motion', reducedMotion.value || systemReduced.value ? 'reduced' : null)

    const size = TEXT_SIZES.find((entry) => entry === textSize.value) ?? 100
    set('data-text-size', size === 100 ? null : String(size))
    root.style.fontSize = size === 100 ? '' : `${size}%`
    root.style.setProperty('--text-scale', String(size / 100))

    const accent = hexToOklch(accentColor.value)
    set('data-accent', accent && '')
    if (accent) {
      root.style.setProperty('--accent-hue', accent.hue.toFixed(1))
      root.style.setProperty('--accent-chroma', Math.min(1, accent.chroma / INDIGO_CHROMA).toFixed(3))
    } else {
      root.style.removeProperty('--accent-hue')
      root.style.removeProperty('--accent-chroma')
    }
  })
}
