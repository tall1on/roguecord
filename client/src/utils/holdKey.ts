import { watch } from 'vue'
import { storedRef } from './preferences'

/** Keys to hold, besides the one for push to talk. Empty is off. */
export const voiceKeys = storedRef('audio:keys:v1', { priority: '', whisper: '' })

export const holdKeyOptions = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => ({ value: `Key${letter}`, label: letter })),
  { value: 'Space', label: 'Space' },
  { value: 'ControlRight', label: 'Right Ctrl' },
  { value: 'AltRight', label: 'Right Alt' }
]

export const holdKeyLabel = (code: string): string =>
  holdKeyOptions.find(({ value }) => value === code)?.label ?? code.replace(/^(Key|Digit)/, '')

/** Whether the key press is meant for something else, such as a text field. */
const isTaken = (event: KeyboardEvent) => event.defaultPrevented || (event.target instanceof HTMLElement
  && (event.target.isContentEditable || !!event.target.closest('input,textarea,select')
    || (event.code === 'Space' && !!event.target.closest('button'))))

/** Calls `onChange` when a key goes down and up again. It counts as up when the window loses the focus. */
export function listenToHeldKey(key: () => string, onChange: (held: boolean) => void): void {
  let held = false
  const set = (next: boolean) => {
    if (held === next) return
    held = next
    onChange(next)
  }
  window.addEventListener('keydown', (event) => {
    if (!key() || event.code !== key() || event.repeat || isTaken(event)) return
    event.preventDefault()
    set(true)
  })
  window.addEventListener('keyup', (event) => { if (event.code === key()) set(false) }, true)
  window.addEventListener('blur', () => set(false))
  watch(key, () => set(false))
}
