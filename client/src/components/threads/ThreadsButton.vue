<script setup lang="ts">
import { MessagesSquare } from 'lucide-vue-next'
import type { Channel } from '../../stores/chat'
import { messagePanel, toggleMessagePanel } from '../../ui/messageTools'

defineProps<{ channel: Channel }>()
</script>

<template>
  <button
    type="button"
    class="grid h-9 w-9 place-items-center rounded-xl transition-colors hover:bg-zinc-800 hover:text-white phone:h-11 phone:w-11"
    :class="messagePanel === 'threads' ? 'bg-zinc-800 text-white' : 'text-zinc-400'"
    title="Threads"
    aria-label="Threads"
    :aria-pressed="messagePanel === 'threads'"
    @click="toggleMessagePanel('threads')"
  >
    <MessagesSquare class="h-[18px] w-[18px]" />
  </button>
</template>
