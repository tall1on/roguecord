import { isTauri } from './isTauri'
import { toGlobalShortcut, type Binding } from './keybinds'

type ShortcutEvent = { state: 'Pressed' | 'Released' }
export type GlobalKey = { binding: Binding; onChange: (pressed: boolean) => void }

/** A reload of the page can leave some behind, so the first change always clears them. */
let mayHaveKeys = true
/** One change after the other, because the last one has to win. */
let queue: Promise<unknown> = Promise.resolve()

/**
 * Replaces all shortcuts that work while another program is in front. They take their key away from all other
 * programs, so ask for them only as long as they are needed. Returns the keys the system refused.
 */
export const setGlobalKeys = (keys: GlobalKey[]): Promise<Binding[]> => {
  if (!isTauri()) return Promise.resolve([])
  const change = queue.then(async () => {
    const { invoke, Channel } = await import('@tauri-apps/api/core')
    if (mayHaveKeys) {
      await invoke('plugin:global-shortcut|unregister_all')
      mayHaveKeys = false
    }
    const refused: Binding[] = []
    for (const { binding, onChange } of keys) {
      const shortcut = toGlobalShortcut(binding)
      if (!shortcut) continue
      const handler = new Channel<ShortcutEvent>()
      handler.onmessage = ({ state }) => onChange(state === 'Pressed')
      try {
        await invoke('plugin:global-shortcut|register', { shortcuts: [shortcut], handler })
        mayHaveKeys = true
      } catch (error) {
        // Usually another program has it.
        console.warn(`Could not register the global key ${shortcut}:`, error)
        refused.push(binding)
      }
    }
    return refused
  })
  queue = change.catch(() => {})
  return change
}
