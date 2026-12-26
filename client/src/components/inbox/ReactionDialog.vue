<script setup lang="ts">
import { useChatStore } from '../../stores/chat'
import { letterKey, type Letter } from '../../utils/inboxTypes'
import EmojiPickerPanel from '../common/EmojiPickerPanel.vue'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ letter: Letter }>()
const emit = defineEmits<{ close: [] }>()
const { inbox } = useChatStore()

const react = ({ i }: { i: string }) => {
  inbox.submit({ type: 'react', key: letterKey(props.letter), emoji: i })
  emit('close')
}
</script>

<template>
  <DialogFrame title="React" width="w-[26rem]" @close="emit('close')">
    <EmojiPickerPanel class="static! mx-auto shadow-none!" open action="Close" @action="emit('close')" @select="react" />
  </DialogFrame>
</template>
