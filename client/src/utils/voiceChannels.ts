import type { Channel } from '../stores/chat'

/** Older servers send channels without these settings and do not know the messages for them. */
export const supportsVoiceSettings = (channels: readonly Channel[]): boolean =>
  channels.some(({ user_limit }) => user_limit !== undefined)

export const isCallChannel = (channel: Pick<Channel, 'type'>): boolean => channel.type === 'voice' || channel.type === 'drive'

export const MAX_USER_LIMIT = 99
export const BITRATE = { min: 8, max: 384, step: 8 }
export const MAX_PASSWORD_LENGTH = 128
