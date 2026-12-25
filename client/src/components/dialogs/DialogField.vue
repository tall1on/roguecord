<script setup lang="ts">
import { useId } from 'vue'

/** A label above a field. The field gets `id` and `fieldClass`. */
defineProps<{ label: string; hint?: string }>()
const id = useId()
const fieldClass = 'w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white shadow-xs outline-hidden placeholder:text-zinc-600 focus:ring-1 focus:ring-indigo-500'
</script>

<template>
  <div>
    <label :for="id" class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">{{ label }}</label>
    <slot :id="id" :field-class="fieldClass" />
    <p v-if="hint" class="mt-1.5 text-xs text-zinc-500">{{ hint }}</p>
  </div>
</template>
