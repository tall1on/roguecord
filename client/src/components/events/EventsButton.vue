<script setup lang="ts">
import { CalendarDays } from 'lucide-vue-next'
import { computed } from 'vue'
import { useEventsStore } from '../../stores/events'
import { openEvents } from '../../ui/eventDialogs'

/** Above the channels: the way to the events, with how many are to come. */
const events = useEventsStore()
const running = computed(() => events.upcoming.filter(({ status }) => status === 'running').length)
const shows = computed(() => events.available && (events.upcoming.length > 0 || events.past.length > 0 || events.canCreate))
const label = computed(() => `Events, ${events.upcoming.length} planned${running.value ? `, ${running.value} running` : ''}`)
</script>

<template>
  <button
    v-if="shows"
    type="button"
    class="mb-2 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-200 phone:min-h-11 focus-visible:outline-2 focus-visible:outline-indigo-400"
    :aria-label="label"
    aria-haspopup="dialog"
    @click="openEvents()"
    @contextmenu.stop.prevent
  >
    <CalendarDays class="h-4 w-4 shrink-0" />
    <span class="min-w-0 flex-1 truncate">Events</span>
    <span v-if="running" class="shrink-0 rounded-full bg-green-500/20 px-2 text-xs font-semibold leading-5 text-green-300">Now</span>
    <span v-if="events.upcoming.length" class="shrink-0 rounded-full bg-zinc-800 px-2 text-xs font-semibold leading-5 tabular-nums text-zinc-300">{{ events.upcoming.length }}</span>
  </button>
</template>
