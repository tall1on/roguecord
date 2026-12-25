import type { NotificationLevel } from './notificationRules'

export const LEVEL_LABELS: Record<NotificationLevel, string> = { all: 'All messages', mentions: 'Only mentions', none: 'Nothing' }

/** In seconds, 0 is until it is turned back on. */
export const MUTE_DURATIONS: [string, number][] = [
  ['For 1 hour', 3600], ['For 8 hours', 8 * 3600], ['For 24 hours', 24 * 3600], ['Until I turn it on', 0]
]
