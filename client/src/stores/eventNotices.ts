import { defineStore } from 'pinia'
import { formatEventTime } from '../utils/events'
import { storedRef } from '../utils/preferences'
import { formatRelative } from '../utils/timestamps'
import { useNotificationsStore } from './notifications'

export type EventNotice = { kind: 'start' | 'reminder' | 'cancelled'; id: string; name: string; starts_at: number; channel_id: string | null }

const MAX_KEPT = 200

/** Tells members about events they are interested in, once per device, on the open server and on others. */
export const useEventNoticesStore = defineStore('eventNotices', () => {
  const notifications = useNotificationsStore()
  const shown = storedRef<string[]>('events:notices', [])

  const describe = ({ kind, name, starts_at }: EventNotice, now: number): string => {
    if (kind === 'cancelled') return `${name} on ${formatEventTime(starts_at)} is cancelled`
    if (kind === 'reminder') return `${name} starts ${formatRelative(starts_at, now)}`
    return now - starts_at < 5 * 60_000 ? `${name} starts now` : `${name} started ${formatRelative(starts_at, now)}`
  }

  const keyOf = ({ kind, id, starts_at }: EventNotice) => `${kind}:${id}:${starts_at}`
  /** For what the member did themselves. */
  const skip = (notice: EventNotice) => { shown.value = [...shown.value.slice(1 - MAX_KEPT), keyOf(notice)] }

  /** `serverName` is for a server that is not open. That one has already checked what the member wants to hear about. */
  const show = (notice: EventNotice, address: string, serverName?: string) => {
    if (shown.value.includes(keyOf(notice)) || (serverName === undefined && !notifications.wantsEvents(notice.channel_id))) return
    skip(notice)
    const text = describe(notice, Date.now())
    notifications.notifyEvent({ text, serverName, tag: `event:${notice.id}`, address, eventId: notice.id, channelId: notice.kind === 'start' ? notice.channel_id : null })
  }

  return { show, skip }
})
