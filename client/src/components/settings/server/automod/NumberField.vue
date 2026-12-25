<script setup lang="ts">
/** A number within a sentence. */
defineProps<{ label: string; min: number; max: number }>()
const value = defineModel<number>({ required: true })
</script>

<template>
  <input
    v-model.number="value" type="number" inputmode="numeric" :min="min" :max="max" :aria-label="label" required
    class="w-20 rounded-lg border border-white/10 bg-zinc-950 p-2 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50"
  />
</template>
