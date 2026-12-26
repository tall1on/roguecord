<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowLeft, CalendarDays, Plus, Users } from 'lucide-vue-next'
import { useEventsStore } from '../../stores/events'
import { openEventEditor } from '../../ui/eventDialogs'
import type { ServerEvent } from '../../utils/events'
import DialogFrame from '../ui/DialogFrame.vue'
import EventDetails from './EventDetails.vue'
import EventPlace from './EventPlace.vue'
import EventStatusLine from './EventStatusLine.vue'

const props = defineProps<{ eventId?: string }>()
const emit = defineEmits<{ close: [] }>()

const store = useEventsStore()
const selectedId = ref(props.eventId ?? null)
const selected = computed(() => selectedId.value ? store.events.get(selectedId.value) : undefined)
const showsPast = ref(false)
const content = ref<HTMLElement | null>(null)
const lists = computed<{ title: string; events: ServerEvent[] }[]>(() => [
  { title: '', events: store.upcoming },
  ...(showsPast.value ? [{ title: 'Past events', events: store.past }] : [])
])

/** Keeps the focus in what is shown, for keyboards and screen readers. */
const show = async (id: string | null) => {
  const previous = selectedId.value
  selectedId.value = id
  await nextTick()
  content.value?.querySelector<HTMLElement>(id ? '[data-back]' : `[data-event="${CSS.escape(previous ?? '')}"]`)?.focus()
}
</script>

<template>
  <DialogFrame :title="selected ? selected.name : 'Events'" width="w-[34rem]" @close="emit('close')">
    <div ref="content">
      <template v-if="selectedId">
        <button type="button" data-back class="-ml-2 mb-3 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-zinc-400 hover:bg-zinc-900 hover:text-white phone:min-h-11" @click="show(null)">
          <ArrowLeft class="h-4 w-4" />All events
        </button>
        <EventDetails v-if="selected" :key="selected.id" :event="selected" @close="emit('close')" />
        <p v-else class="py-8 text-center text-sm text-zinc-500">This event does not exist any more.</p>
      </template>

      <template v-else>
        <p v-if="!store.upcoming.length" class="flex flex-col items-center gap-3 py-8 text-center text-sm text-zinc-500">
          <CalendarDays class="h-8 w-8" aria-hidden="true" />Nothing is planned.
        </p>
        <section v-for="list in lists" :key="list.title" :aria-label="list.title || 'Planned events'">
          <h3 v-if="list.title" class="mb-2 mt-5 text-xs font-bold uppercase tracking-wider text-zinc-500">{{ list.title }}</h3>
          <ul class="space-y-2">
            <li v-for="event in list.events" :key="event.id">
              <button
                type="button"
                :data-event="event.id"
                class="flex w-full items-center gap-3 rounded-xl border border-white/5 bg-zinc-900 p-3 text-left transition-colors hover:border-white/15 focus-visible:outline-2 focus-visible:outline-indigo-400"
                @click="show(event.id)"
              >
                <img v-if="event.image_url" :src="event.image_url" alt="" loading="lazy" class="h-14 w-14 shrink-0 rounded-lg object-cover" />
                <span class="min-w-0 flex-1 space-y-1">
                  <EventStatusLine :event="event" />
                  <span v-twemoji="event.name" class="block text-sm font-semibold text-white [overflow-wrap:anywhere]"></span>
                  <EventPlace :event="event" />
                </span>
                <span class="flex shrink-0 items-center gap-1 text-xs tabular-nums text-zinc-400"><Users class="h-3.5 w-3.5" aria-hidden="true" />{{ event.interested }}<span class="sr-only"> interested</span></span>
              </button>
            </li>
          </ul>
        </section>
        <button v-if="store.past.length" type="button" class="mt-3 rounded-lg px-2 py-2 text-xs font-medium text-zinc-400 hover:text-white phone:min-h-11" :aria-expanded="showsPast" @click="showsPast = !showsPast">
          {{ showsPast ? 'Hide past events' : `Show past events (${store.past.length})` }}
        </button>
      </template>
    </div>
    <template #actions>
      <button v-if="!selectedId && store.canCreate" type="button" class="mr-auto flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 phone:min-h-11" @click="openEventEditor()"><Plus class="h-4 w-4" />Create event</button>
      <button type="button" class="rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 phone:min-h-11" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
