<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { Channel } from '../../stores/chat'
import { openDialog } from '../../ui/dialogs'

const props = defineProps<{ channel: Channel }>()
const ChannelTopicDialog = defineAsyncComponent(() => import('../dialogs/ChannelTopicDialog.vue'))
const open = () => openDialog(ChannelTopicDialog, { name: props.channel.name, topic: props.channel.topic })
</script>

<template>
  <button
    v-if="channel.topic"
    type="button"
    class="min-w-0 flex-1 basis-0 truncate rounded-sm border-l border-white/10 pl-3 text-left text-sm text-zinc-400 transition-colors hover:text-zinc-200 phone:h-6 phone:max-w-full phone:flex-none phone:border-0 phone:pl-0 phone:text-xs"
    title="Show the whole topic"
    @click="open"
  ><span class="sr-only">Topic: </span>{{ channel.topic }}</button>
</template>
