import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { onServerEvent } from '../stores/serverEvents'
import type { ServerEvent } from '../utils/events'
import { openDialog } from './dialogs'
import { goToServer } from './navigation'

const EventsDialog = defineAsyncComponent(() => import('../components/events/EventsDialog.vue'))
const EventEditorDialog = defineAsyncComponent(() => import('../components/events/EventEditorDialog.vue'))
const ShareEventDialog = defineAsyncComponent(() => import('../components/events/ShareEventDialog.vue'))

/** All events of the server, or one of them. */
export const openEvents = (eventId?: string) => openDialog(EventsDialog, { eventId })
/** For a new event, or to change one. */
export const openEventEditor = (event?: ServerEvent) => openDialog(EventEditorDialog, { event })
export const openShareEvent = (event: ServerEvent) => openDialog(ShareEventDialog, { event })

/** Shows an event that can be on another server. */
export const openEventOn = (address: string, eventId: string) => {
  const chat = useChatStore()
  const isOpen = () => chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)?.address === address
  if (isOpen() && chat.isConnected) return void openEvents(eventId)
  if (!chat.savedConnections.some((connection) => connection.address === address)) return
  goToServer(address)
  const stop = onServerEvent('events_list', () => {
    stop()
    if (isOpen()) openEvents(eventId)
  })
}
