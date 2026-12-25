<script setup lang="ts">
import { computed } from 'vue'
import { LockKeyhole } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useWebRtcStore } from '../../stores/webrtc'

const props = defineProps<{ channelId: string }>()
const chat = useChatStore()
const rtc = useWebRtcStore()
const channel = computed(() => chat.channels.find(({ id }) => id === props.channelId))
const count = computed(() => rtc.channelParticipants.get(props.channelId)?.length ?? 0)
</script>

<template>
  <LockKeyhole v-if="channel?.has_password" class="ml-1.5 h-3 w-3 shrink-0 text-zinc-500" aria-label="Has a password" />
  <span
    v-if="channel?.user_limit"
    class="ml-1.5 shrink-0 rounded bg-zinc-800/80 px-1 text-[10px] font-semibold tabular-nums"
    :class="count >= channel.user_limit ? 'text-amber-300' : 'text-zinc-400'"
    :title="`${count} of ${channel.user_limit} people`"
  >{{ count }}/{{ channel.user_limit }}</span>
</template>
