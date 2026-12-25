import { hourFormat } from './preferences'

/** The setting as `Intl` wants it. Undefined leaves it to the language of the system. */
export const getHour12 = (): boolean | undefined => hourFormat.value === 'system' ? undefined : hourFormat.value === '12'

export const formatClock = (date: Date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: getHour12() })
export const formatDateTime = (date: Date) => date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short', hour12: getHour12() })
