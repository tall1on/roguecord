<script setup lang="ts">
import { SmilePlus } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../../stores/chat'
import { openDialog } from '../../ui/dialogs'
import type { MenuTargets } from '../../ui/menus'
import { letterKey } from '../../utils/inboxTypes'

const props = defineProps<{ target: MenuTargets['letter'] }>()
const emit = defineEmits<{ close: [] }>()

const ReactionDialog = defineAsyncComponent(() => import('./ReactionDialog.vue'))
const { inbox } = useChatStore()
const options = ['👍', '❤️', '😂', '😮', '🎉']

const toggle = (emoji: string) => {
  inbox.submit({ type: 'react', key: letterKey(props.target.letter), emoji })
  emit('close')
}
const openAll = () => {
  openDialog(ReactionDialog, { letter: props.target.letter })
  emit('close')
}
const buttonClass = 'flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-zinc-900/70 text-base text-zinc-200 transition-colors hover:bg-zinc-800/80'
</script>

<template>
  <div class="flex flex-wrap gap-2 px-2 pb-2 pt-1">
    <button v-for="emoji in options" :key="emoji" type="button" :class="buttonClass" role="menuitem" :aria-label="`React with ${emoji}`" @click="toggle(emoji)">
      <span v-twemoji="emoji" class="inline-flex items-center justify-center"></span>
    </button>
    <button type="button" :class="buttonClass" role="menuitem" aria-label="React with another emoji" title="Another emoji" @click="openAll"><SmilePlus class="h-4 w-4" /></button>
  </div>
</template>
