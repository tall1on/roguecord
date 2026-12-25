<script setup lang="ts">
import DialogFrame from '../ui/DialogFrame.vue'

defineProps<{ name: string; topic: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <DialogFrame :title="name" width="w-[32rem]" @close="emit('close')">
    <p class="select-text whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-300">{{ topic }}</p>
    <template #actions>
      <button type="button" class="rounded-lg bg-zinc-800 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
