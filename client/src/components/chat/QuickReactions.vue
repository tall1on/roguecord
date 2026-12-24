<script setup lang="ts">
import { useChatStore } from '../../stores/chat'
import type { MenuTargets } from '../../ui/menus'

const props = defineProps<{ target: MenuTargets['message'] }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const options = ['👍', '❤️', '😂', '😮', '🎉']

const toggle = (emoji: string) => {
  chatStore.toggleMessageReaction(props.target.message.channel_id, props.target.message.id, emoji)
  emit('close')
}
</script>

<template>
  <div class="flex flex-wrap gap-2 px-2 pb-2 pt-1">
    <button
      v-for="emoji in options"
      :key="emoji"
      type="button"
      class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-zinc-900/70 text-base text-zinc-200 transition-colors hover:bg-zinc-800/80"
      role="menuitem"
      :aria-label="`React with ${emoji}`"
      @click="toggle(emoji)"
    >
      <span v-twemoji="emoji" class="inline-flex items-center justify-center"></span>
    </button>
  </div>
</template>
