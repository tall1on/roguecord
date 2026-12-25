<script setup lang="ts">
import type { Expression } from '../../utils/expressions'
import EmojiPickerPanel from '../common/EmojiPickerPanel.vue'
import DialogFrame from '../ui/DialogFrame.vue'

defineProps<{ title: string; withCustom?: boolean; clearLabel?: string }>()
const emit = defineEmits<{ close: []; select: [emoji: { i: string; custom?: Expression }]; clear: [] }>()

const select = (emoji: { i: string; custom?: Expression }) => {
  emit('select', emoji)
  emit('close')
}
const clear = () => {
  emit('clear')
  emit('close')
}
</script>

<template>
  <DialogFrame :title="title" width="w-[24rem]" @close="emit('close')">
    <EmojiPickerPanel open embedded :with-custom="withCustom" @select="select" />
    <template #actions>
      <button v-if="clearLabel" type="button" class="mr-auto rounded-lg px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white" @click="clear">{{ clearLabel }}</button>
      <button type="button" class="rounded-lg bg-zinc-800 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="emit('close')">Cancel</button>
    </template>
  </DialogFrame>
</template>
