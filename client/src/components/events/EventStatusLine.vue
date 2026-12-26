<script setup lang="ts">
import { computed } from 'vue'
import { Repeat } from 'lucide-vue-next'
import { useNow } from '../../composables/useNow'
import { formatEventSpan, type ServerEvent } from '../../utils/events'
import { formatRelative } from '../../utils/timestamps'

/** When an event is, in the time zone of the reader, and compared to now. */
const props = defineProps<{ event: ServerEvent }>()
const now = useNow()
const state = computed(() => {
  const { status, starts_at } = props.event
  if (status === 'running') return { text: 'Running now', color: 'text-green-300' }
  if (status === 'cancelled') return { text: 'Cancelled', color: 'text-red-300' }
  if (status === 'over') return { text: 'Over', color: 'text-zinc-500' }
  return { text: starts_at > now.value ? `Starts ${formatRelative(starts_at, now.value)}` : 'Starts now', color: 'text-indigo-300' }
})
</script>

<template>
  <p class="text-xs font-medium text-zinc-400">
    <span class="font-semibold" :class="state.color">{{ state.text }}</span> · {{ formatEventSpan(event) }}
    <Repeat v-if="event.recurrence" class="ml-1 inline h-3 w-3 align-[-1px]" role="img" aria-label="Repeats" />
  </p>
</template>
