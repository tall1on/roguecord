<script setup lang="ts">
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-vue-next'

/** Order and removal of one entry of a list that is being edited. */
defineProps<{ name: string; first: boolean; last: boolean }>()
const emit = defineEmits<{ move: [by: -1 | 1]; remove: [] }>()
const buttonClass = 'grid h-9 w-9 shrink-0 place-items-center rounded-lg text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:text-white disabled:opacity-30 touch:h-11 touch:w-11'
</script>

<template>
  <div class="flex shrink-0">
    <button type="button" :class="buttonClass" :disabled="first" :aria-label="`Move ${name} up`" @click="emit('move', -1)"><ArrowUp class="h-4 w-4" /></button>
    <button type="button" :class="buttonClass" :disabled="last" :aria-label="`Move ${name} down`" @click="emit('move', 1)"><ArrowDown class="h-4 w-4" /></button>
    <button type="button" :class="buttonClass" :aria-label="`Remove ${name}`" @click="emit('remove')"><Trash2 class="h-4 w-4" /></button>
  </div>
</template>
