<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Search } from 'lucide-vue-next'

const props = defineProps<{
  label: string
  /** Starts with the cursor in it. Not on touch screens, where the keyboard would cover the results. */
  focused?: boolean
}>()
const text = defineModel<string>({ required: true })
const input = ref<HTMLInputElement | null>(null)

onMounted(() => { if (props.focused && window.matchMedia('(hover: hover)').matches) input.value?.focus() })
</script>

<template>
  <label class="flex min-h-9 items-center gap-2 rounded-lg border border-white/10 bg-zinc-950 px-2.5 focus-within:border-indigo-500/50 focus-within:ring-1 focus-within:ring-indigo-500/50 touch:min-h-11">
    <Search class="h-4 w-4 shrink-0 text-zinc-500" />
    <input ref="input" v-model="text" type="search" :aria-label="label" :placeholder="label" class="w-full min-w-0 bg-transparent py-1.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden" />
  </label>
</template>
