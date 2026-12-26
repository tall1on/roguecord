<script setup lang="ts">
import { useChatStore } from '../../stores/chat'
import { letterKey, type Letter } from '../../utils/inboxTypes'
import ActionDialog from '../dialogs/ActionDialog.vue'

const props = defineProps<{ letter: Letter }>()
const emit = defineEmits<{ close: [] }>()
const { inbox } = useChatStore()
const remove = async () => inbox.submit({ type: 'remove', key: letterKey(props.letter) })
</script>

<template>
  <ActionDialog title="Delete for everybody?" action="Delete" danger :run="remove" @close="emit('close')">
    <p class="text-sm text-zinc-300">{{ letter.file ? 'The message and its file disappear' : 'The message disappears' }} from all devices in this conversation, as soon as they are online.</p>
    <p class="text-sm text-zinc-400">A device that never comes online again keeps it, and so does one with an older version of Roguecord. Whoever read it can have copied it.</p>
  </ActionDialog>
</template>
