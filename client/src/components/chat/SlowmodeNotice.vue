<script setup lang="ts">
import { computed, watch } from 'vue'
import { Timer } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { useSlowmodeStore } from '../../stores/slowmode'
import { formatCountdown, formatSlowmode } from '../../utils/slowmode'

const props = defineProps<{ channel: Channel }>()

const chat = useChatStore()
const slowmode = useSlowmodeStore()
const remaining = computed(() => slowmode.remaining(props.channel))
const canWrite = computed(() => chat.canInChannel(props.channel.id, props.channel.type === 'rss' ? 'send_rss_messages' : 'send_messages'))

// After opening the channel, after a change of the time, and after a reconnect.
watch(() => slowmode.applies(props.channel) && !chat.isInitialSyncPending ? `${props.channel.id} ${props.channel.slowmode_seconds}` : '', (key) => {
  if (key) slowmode.request(props.channel.id)
}, { immediate: true })
</script>

<template>
  <p v-if="channel.slowmode_seconds && canWrite" class="mt-1.5 flex items-center gap-1.5 text-xs text-zinc-500">
    <Timer class="h-3.5 w-3.5 shrink-0" :class="remaining ? 'text-amber-300' : ''" />
    <span v-if="remaining" class="tabular-nums text-amber-200">Slowmode: you can write again in {{ formatCountdown(remaining) }}</span>
    <span v-else-if="slowmode.applies(channel)">Slowmode: one message every {{ formatSlowmode(channel.slowmode_seconds).replace(/^1 /, '') }}</span>
    <span v-else>Slowmode is on, but not for you</span>
  </p>
</template>
