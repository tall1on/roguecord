import { storedRef } from './preferences'

export const SOUNDS = {
  message: { label: 'New message', file: '/wav/new_notification.mp3' },
  privateMessage: { label: 'New private message', file: '/wav/new_notification.mp3' },
  call: { label: 'Private call', file: '/wav/new_notification.mp3' },
  screenShare: { label: 'Somebody shares their screen', file: '/wav/screenshare.mp3' }
} as const
export type SoundId = keyof typeof SOUNDS

/** Sounds that were turned off. New ones are on. */
export const mutedSounds = storedRef<SoundId[]>('settings:mutedSounds', [])

const DEBOUNCE_MS = 1000
const lastPlayed = new Map<string, number>()

/** `test` plays it also when it is turned off. */
export const playSound = (id: SoundId, { test = false } = {}) => {
  if (!test && mutedSounds.value.includes(id)) return
  const { file } = SOUNDS[id]
  const now = Date.now()
  if (now - (lastPlayed.get(file) ?? 0) < DEBOUNCE_MS) return
  lastPlayed.set(file, now)
  const audio = new Audio(file)
  audio.volume = 0.7
  void audio.play().catch(() => {})
}
