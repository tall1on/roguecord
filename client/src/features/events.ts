import { defineAsyncComponent } from 'vue'
import { useEventsStore } from '../stores/events'
import { addMessageBlock } from '../ui/messageBlocks'
import { findEventLinks, isOnlyEventLink } from '../utils/events'

const EventCards = defineAsyncComponent(() => import('../components/events/EventCards.vue'))

export const startEvents = () => {
  const store = useEventsStore()
  addMessageBlock({
    id: 'event',
    order: 200,
    // Only events that this member can see. All others are links like any other.
    shows: ({ content }) => findEventLinks(content).some((id) => store.events.has(id)),
    component: EventCards,
    replacesText: ({ content }) => isOnlyEventLink(content)
  })
}
