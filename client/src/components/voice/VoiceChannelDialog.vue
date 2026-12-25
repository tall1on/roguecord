<script setup lang="ts">
import type { Channel } from '../../stores/chat'
import DialogFrame from '../ui/DialogFrame.vue'
import VoiceChannelSection from './VoiceChannelSection.vue'

defineProps<{ channel: Channel }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <DialogFrame :title="`Voice settings of ${channel.name}`" @close="emit('close')">
    <VoiceChannelSection :channel="channel" />
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
