<script setup lang="ts">
import { useChatStore } from '../../stores/chat'
import ActionDialog from '../dialogs/ActionDialog.vue'

const props = defineProps<{ person: string; name: string }>()
const emit = defineEmits<{ close: [] }>()
const { inbox } = useChatStore()
const block = async () => inbox.submit({ type: 'person', person: props.person, value: { blocked: true } })
</script>

<template>
  <ActionDialog :title="`Block ${name}?`" action="Block" danger :run="block" @close="emit('close')">
    <p class="text-sm text-zinc-300">You will not get private messages, reactions, files or calls from {{ name }} anymore, on all your devices and also in groups. What they send meanwhile is lost.</p>
    <p class="text-sm text-zinc-400">They are not told. In groups, they still get what you write. Channels of servers are not affected.</p>
  </ActionDialog>
</template>
