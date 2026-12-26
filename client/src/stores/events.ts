import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import { byLatest, byTime, isOpenEvent, type ServerEvent } from '../utils/events'
import { getHttpBaseFromWsAddress } from '../utils/wsMessageCore'
import { useChatStore } from './chat'
import { type EventNotice, useEventNoticesStore } from './eventNotices'
import { onServerEvent, onServerReset } from './serverEvents'

/** What somebody fills in to plan an event. `image` is a data URL, null for none, or missing to keep the picture. */
export type EventInput = Pick<ServerEvent, 'name' | 'description' | 'channel_id' | 'location' | 'starts_at' | 'ends_at' | 'time_zone' | 'recurrence' | 'reminder_minutes'>
  & { image?: string | null }
export type EventAction = 'start' | 'end' | 'skip' | 'cancel'

/** How long after its start somebody who just came online is still told that an event is running. */
const STARTED_LATELY_MS = 3 * 3_600_000

/** The events of the open server. */
export const useEventsStore = defineStore('events', () => {
  const chat = useChatStore()
  const notices = useEventNoticesStore()
  const events = reactive(new Map<string, ServerEvent>())
  const interestedIds = reactive(new Set<string>())
  /** Whether the server knows events. */
  const available = ref(false)

  const address = computed(() => chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)?.address ?? '')
  const store = (event: ServerEvent) => {
    const { image_url } = event
    // Paths belong to the server, whose address can be another one than that of the app.
    events.set(event.id, { ...event, image_url: image_url?.startsWith('/') ? `${getHttpBaseFromWsAddress(address.value, window.location.origin)}${image_url}` : image_url })
  }
  const remove = (id: string) => {
    events.delete(id)
    interestedIds.delete(id)
  }
  const toNotice = (kind: EventNotice['kind'], event: ServerEvent): EventNotice => ({
    kind, id: event.id, name: event.name, starts_at: event.starts_at, channel_id: event.channel_id
  })

  const load = () => { chat.send('get_events') }
  onServerEvent('authenticated', load)
  onServerEvent('events_list', (payload: { events: ServerEvent[]; interested_ids: string[] }) => {
    available.value = true
    events.clear()
    interestedIds.clear()
    for (const event of payload.events) store(event)
    for (const id of payload.interested_ids) if (events.has(id)) interestedIds.add(id)
    for (const event of events.values()) {
      if (event.status === 'running' && interestedIds.has(event.id) && Date.now() - event.starts_at < STARTED_LATELY_MS) notices.show(toNotice('start', event), address.value)
    }
  })
  onServerEvent('event_updated', ({ event }) => store(event))
  onServerEvent('event_removed', ({ event_id }) => remove(event_id))
  onServerEvent('event_interest', ({ event_id, interested }) => {
    const event = events.get(event_id)
    if (event) events.set(event_id, { ...event, interested })
  })
  onServerEvent('event_interest_set', ({ event_id, interested }) => {
    if (interested) interestedIds.add(event_id)
    else interestedIds.delete(event_id)
  })
  onServerEvent('event_notice', ({ kind, event }) => notices.show(toNotice(kind, event), address.value))
  // The events in a voice channel come and go with the right to see it.
  let reload: number | undefined
  onServerEvent('channel_created', () => {
    if (!available.value) return
    window.clearTimeout(reload)
    reload = window.setTimeout(load, 300)
  })
  onServerEvent('channel_deleted', ({ channel_id }) => {
    for (const event of [...events.values()]) if (event.channel_id === channel_id) remove(event.id)
  })
  onServerReset(() => {
    window.clearTimeout(reload)
    events.clear()
    interestedIds.clear()
    available.value = false
  })

  const upcoming = computed(() => [...events.values()].filter(isOpenEvent).sort(byTime))
  const past = computed(() => [...events.values()].filter((event) => !isOpenEvent(event)).sort(byLatest))
  const canManage = computed(() => chat.currentUserHasPermission('manage_events'))
  const canCreate = computed(() => available.value && !chat.ownTimeout && (canManage.value || chat.currentUserHasPermission('create_events')))

  /** The server decides, and also looks at the roles. This only hides what would be refused. */
  const canChange = (event: ServerEvent) => {
    if (!canCreate.value) return false
    if (event.creator_id === chat.currentUser?.id) return true
    const creator = chat.users.find(({ id }) => id === event.creator_id)
    return canManage.value && (!creator || chat.getUserHighestRolePosition(creator) < chat.getUserHighestRolePosition(chat.currentUser))
  }

  let nextRequest = 1
  const change = (type: string, payload: object) => {
    const request_id = `event-${nextRequest++}`
    return chat.request<string>(type, { ...payload, request_id }, (message) =>
      message.type === 'event_saved' && message.payload.request_id === request_id ? message.payload.event_id : null)
  }
  const save = (input: EventInput, eventId?: string) => change(eventId ? 'update_event' : 'create_event', { ...input, event_id: eventId })
  const act = async (event: ServerEvent, action: EventAction) => {
    await change('set_event_status', { event_id: event.id, action })
    if (action === 'start') notices.skip(toNotice('start', event))
  }
  const erase = (event: ServerEvent) => chat.request('delete_event', { event_id: event.id }, ({ type, payload }) =>
    type === 'event_removed' && payload.event_id === event.id ? true : null)
  const setInterest = (event: ServerEvent, interested: boolean) => chat.request('set_event_interest', { event_id: event.id, interested }, ({ type, payload }) =>
    type === 'event_interest_set' && payload.event_id === event.id ? true : null)

  return { events, interestedIds, available, address, upcoming, past, canCreate, canChange, save, act, erase, setInterest }
})
