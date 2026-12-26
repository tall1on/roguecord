<script setup lang="ts">
import { computed } from 'vue'
import { ChevronLeft, MessageSquareText } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { goToChannel } from '../../ui/navigation'
import { getChannelIcon } from '../../utils/channelTypes'

const props = defineProps<{ channel: Channel }>()
const chat = useChatStore()
const parent = computed(() => chat.channels.find(({ id }) => id === props.channel.parent_id))
</script>

<template>
  <button
    v-if="parent"
    type="button"
    class="-ml-1.5 flex min-w-0 max-w-[45%] shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white phone:max-w-full phone:py-0 phone:text-xs"
    :aria-label="`Back to ${parent.name}`"
    :title="`Back to ${parent.name}`"
    @click="goToChannel(parent.id)"
  >
    <ChevronLeft class="h-4 w-4 shrink-0 phone:h-3.5 phone:w-3.5" />
    <component :is="getChannelIcon(parent.type)" class="h-4 w-4 shrink-0 phone:h-3 phone:w-3" />
    <span class="truncate">{{ parent.name }}</span>
  </button>
  <h2 class="flex min-w-0 max-w-full items-center text-[15px] font-bold text-white">
    <MessageSquareText class="mr-1.5 h-4 w-4 shrink-0 text-zinc-500 phone:hidden" />
    <span class="truncate">{{ channel.name }}</span>
  </h2>
</template>
