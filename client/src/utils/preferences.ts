import { ref, watch, type Ref } from 'vue'

/** A setting of this device. Every use shares the same value, and changes are saved right away. */
export const storedRef = <T>(key: string, fallback: T): Ref<T> => {
  let initial = fallback
  try {
    const stored = localStorage.getItem(key)
    if (stored !== null) initial = JSON.parse(stored) as T
  } catch {
    // Something unreadable counts as not set.
  }
  const value = ref(initial) as Ref<T>
  watch(value, (next) => {
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch (error) {
      console.warn(`Could not save ${key}:`, error)
    }
  }, { deep: true })
  return value
}

export type HourFormat = 'system' | '12' | '24'
export const hourFormat = storedRef<HourFormat>('settings:hourFormat', 'system')
export const autoConnectLastServer = storedRef('settings:autoConnectLastServer', true)
