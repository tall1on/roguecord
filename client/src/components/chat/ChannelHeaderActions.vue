<script setup lang="ts">
import { computed } from 'vue'
import { Pin, Search } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { getHeaderActions } from '../../ui/messageBlocks'
import { messagePanel, toggleMessagePanel } from '../../ui/messageTools'

const props = defineProps<{ channelId: string }>()

const chatStore = useChatStore()
const channel = computed(() => chatStore.channels.find(({ id }) => id === props.channelId))
const others = computed(() => channel.value ? getHeaderActions(channel.value) : [])
const actions = [
  { panel: 'search', label: 'Search messages', icon: Search },
  { panel: 'pins', label: 'Pinned messages', icon: Pin }
] as const
</script>

<template>
  <div v-if="chatStore.hasMessageTools" class="ml-auto flex shrink-0 items-center pl-2">
    <component :is="action.component" v-for="action in others" :key="action.id" :channel="channel!" />
    <template v-for="action in actions" :key="action.panel">
      <button
        v-if="action.panel === 'search' || chatStore.canInChannel(channelId, 'read_message_history')"
        type="button"
        class="grid h-9 w-9 place-items-center rounded-xl transition-colors hover:bg-zinc-800 hover:text-white phone:h-11 phone:w-11"
        :class="messagePanel === action.panel ? 'bg-zinc-800 text-white' : 'text-zinc-400'"
        :title="action.label"
        :aria-label="action.label"
        :aria-pressed="messagePanel === action.panel"
        @click="toggleMessagePanel(action.panel)"
      >
        <component :is="action.icon" class="h-[18px] w-[18px]" />
      </button>
    </template>
  </div>
</template>
