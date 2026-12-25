<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { isRecordingKey } from '../../features/keybinds'
import { useKeybindsStore } from '../../stores/keybinds'
import { isModifierCode, readBinding, type Binding } from '../../utils/keybinds'

const props = defineProps<{ label: string; /** A modifier alone can be held, but not pressed. */ hold?: boolean }>()
const model = defineModel<Binding>({ required: true })

const keybinds = useKeybindsStore()
const recording = ref(false)

const stop = () => {
  if (!recording.value) return
  recording.value = isRecordingKey.value = false
}
const start = () => { recording.value = isRecordingKey.value = true }
const choose = (binding: Binding) => {
  model.value = binding
  stop()
}
const onKeyDown = (event: KeyboardEvent) => {
  if (!recording.value) return
  event.preventDefault()
  event.stopPropagation()
  if (event.code === 'Escape') return stop()
  const binding = readBinding(event)
  // Ctrl can be the start of Ctrl+M. It only counts alone when it is let go again.
  if (binding && !isModifierCode(event.code)) choose(binding)
}
const onKeyUp = (event: KeyboardEvent) => {
  if (!recording.value || !props.hold || !isModifierCode(event.code)) return
  event.preventDefault()
  choose(event.code)
}
onBeforeUnmount(stop)
</script>

<template>
  <div class="flex shrink-0 items-center gap-1">
    <button
      type="button"
      class="min-w-32 rounded-lg border bg-zinc-950 px-3 py-2 text-center font-mono text-xs"
      :class="recording ? 'border-indigo-500 text-indigo-300' : model ? 'border-white/10 text-white hover:border-white/20' : 'border-white/10 text-zinc-500 hover:border-white/20'"
      :aria-label="recording ? `Press a key for ${label}` : `${label}: ${keybinds.format(model)}. Change`"
      @click="start"
      @blur="stop"
      @keydown="onKeyDown"
      @keyup="onKeyUp"
    >{{ recording ? 'Press a key...' : keybinds.format(model) }}</button>
    <button type="button" class="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-white disabled:invisible" :disabled="!model" :aria-label="`Remove the key for ${label}`" @click="model = ''"><X class="h-4 w-4" /></button>
  </div>
</template>
