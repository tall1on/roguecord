<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue'

const props = defineProps<{ value: string; label: string }>()

const id = useId()
const input = ref<HTMLInputElement | null>(null)
const state = ref<'idle' | 'copied' | 'failed'>('idle')
let timer: number | undefined

const copy = async () => {
  window.clearTimeout(timer)
  try {
    await navigator.clipboard.writeText(props.value)
    state.value = 'copied'
  } catch {
    // Browsers only allow it on secure pages.
    input.value?.select()
    state.value = document.execCommand('copy') ? 'copied' : 'failed'
  }
  timer = window.setTimeout(() => { state.value = 'idle' }, 2000)
}
watch(() => props.value, () => { state.value = 'idle' })
onBeforeUnmount(() => window.clearTimeout(timer))
</script>

<template>
  <div>
    <label :for="id" class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">{{ label }}</label>
    <div class="flex rounded-lg border border-white/5 bg-zinc-900 p-1 focus-within:ring-1 focus-within:ring-indigo-500">
      <input :id="id" ref="input" type="text" readonly :value="value" class="w-full min-w-0 bg-transparent p-2 font-mono text-sm text-white focus:outline-hidden" @focus="input?.select()" />
      <button type="button" class="shrink-0 rounded-md bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-indigo-500" @click="copy">
        <span aria-live="polite">{{ state === 'copied' ? 'Copied' : state === 'failed' ? 'Press Ctrl+C' : 'Copy' }}</span>
      </button>
    </div>
  </div>
</template>
