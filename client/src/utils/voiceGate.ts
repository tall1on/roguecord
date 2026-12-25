import { shallowReactive } from 'vue'

/** What the features around a call say about the own microphone. The call store reads it whenever it sends sound. */
export const voiceGate = shallowReactive({
  /** The server would drop the microphone anyway: muted by a moderator, not allowed to speak, or in the AFK channel. */
  silenced: false,
  /** Talking without holding a key is not allowed here. */
  needsKey: false,
  whispering: false,
  /** A button on the screen instead of the key. */
  talkHeld: false,
  priorityHeld: false
})

/** Who is talking with priority in the current call. */
export const prioritySpeakers = shallowReactive(new Set<string>())
const DUCKED_VOLUME = 0.2

/** How loud somebody is played. While a priority speaker talks, all others are quieter. */
export const duckVolume = (userId: string, volume: number): number =>
  prioritySpeakers.size && !prioritySpeakers.has(userId) ? Math.min(1, volume) * DUCKED_VOLUME : volume

/** Passwords of channels this member got into, to get back in after a lost connection. Only kept in memory. */
export const channelPasswords = new Map<string, string>()

/** What this app knows, for the server: moves, refusals with a reason, whispering and priority speakers. */
export const VOICE_VERSION = 2

export const joinDetails = (channelId: string) => ({ voice_version: VOICE_VERSION, password: channelPasswords.get(channelId) })
