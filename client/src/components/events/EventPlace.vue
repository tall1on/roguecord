<script setup lang="ts">
import { computed } from 'vue'
import { MapPin, Volume2 } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import type { ServerEvent } from '../../utils/events'

const props = defineProps<{ event: ServerEvent }>()
const chat = useChatStore()
const channel = computed(() => chat.channels.find(({ id }) => id === props.event.channel_id))
</script>

<template>
  <p class="flex min-w-0 items-start gap-1.5 text-xs text-zinc-400">
    <component :is="event.channel_id ? Volume2 : MapPin" class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    <span class="min-w-0 [overflow-wrap:anywhere]">{{ event.channel_id ? channel?.name ?? 'Voice channel' : event.location }}</span>
  </p>
</template>
