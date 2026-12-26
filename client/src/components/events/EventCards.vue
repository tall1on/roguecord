<script setup lang="ts">
import { computed, ref } from 'vue'
import { Users } from 'lucide-vue-next'
import type { Message } from '../../stores/chat'
import { useEventsStore } from '../../stores/events'
import { openEvents } from '../../ui/eventDialogs'
import { goToChannel } from '../../ui/navigation'
import { findEventLinks } from '../../utils/events'
import EventPlace from './EventPlace.vue'
import EventStatusLine from './EventStatusLine.vue'
import InterestButton from './InterestButton.vue'

const MAX_CARDS = 3
/** The events that a message links to. */
const props = defineProps<{ message: Message }>()
const store = useEventsStore()
const events = computed(() => findEventLinks(props.message.content).flatMap((id) => store.events.get(id) ?? []).slice(0, MAX_CARDS))
const problem = ref('')
</script>

<template>
  <article v-for="event in events" :key="event.id" class="mt-1 w-full max-w-[28rem] overflow-hidden rounded-xl border border-white/10 bg-zinc-900">
    <img v-if="event.image_url" :src="event.image_url" alt="" loading="lazy" class="h-32 w-full object-cover" />
    <div class="space-y-1.5 p-4 phone:p-3">
      <EventStatusLine :event="event" />
      <h3 v-twemoji="event.name" class="text-[15px] font-semibold leading-snug text-white [overflow-wrap:anywhere]"></h3>
      <EventPlace :event="event" />
      <div class="flex flex-wrap items-center gap-2 pt-2">
        <button v-if="event.status === 'running' && event.channel_id" type="button" class="rounded-lg bg-green-500 px-3 py-2 text-sm font-medium text-white hover:brightness-110 phone:min-h-11" @click="goToChannel(event.channel_id)">Join voice</button>
        <InterestButton :event="event" @problem="problem = $event" />
        <button type="button" class="rounded-lg px-3 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white phone:min-h-11" @click="openEvents(event.id)">Details</button>
        <span class="ml-auto flex items-center gap-1 text-xs text-zinc-400"><Users class="h-3.5 w-3.5" aria-hidden="true" />{{ event.interested }}<span class="sr-only"> interested</span></span>
      </div>
    </div>
  </article>
  <p v-if="problem" class="mt-1 text-xs text-red-400" role="alert">{{ problem }}</p>
</template>
