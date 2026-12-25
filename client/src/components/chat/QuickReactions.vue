<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { openEmojiPicker } from '../../ui/emojiPicker'
import type { MenuTargets } from '../../ui/menus'
import { customEmojiText } from '../../utils/expressions'

const props = defineProps<{ target: MenuTargets['message'] }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const options = ['👍', '❤️', '😂', '😮', '🎉']

const toggle = (emoji: string) => {
  chatStore.toggleMessageReaction(props.target.message.channel_id, props.target.message.id, emoji)
  emit('close')
}

const pickAnother = () => {
  const { channel_id, id } = props.target.message
  openEmojiPicker({
    title: 'Add reaction', withCustom: true,
    onSelect: ({ i, custom }) => { chatStore.toggleMessageReaction(channel_id, id, custom ? customEmojiText(custom) : i) }
  })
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
    <button
      type="button"
      class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-zinc-900/70 text-zinc-400 transition-colors hover:bg-zinc-800/80 hover:text-white"
      role="menuitem"
      title="Another emoji"
      aria-label="React with another emoji"
      @click="pickAnother"
    >
      <Plus class="h-4 w-4" />
    </button>
  </div>
</template>
