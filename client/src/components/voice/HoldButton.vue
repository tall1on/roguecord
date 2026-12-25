<script setup lang="ts">
import { onBeforeUnmount } from 'vue'

/** A button that counts as long as it is held, by finger, mouse, Space or Enter. */
defineProps<{ active: boolean }>()
const emit = defineEmits<{ hold: [held: boolean] }>()

let held = false
const set = (next: boolean) => {
  if (held === next) return
  held = next
  emit('hold', next)
}
const press = (event: PointerEvent) => {
  if (event.button !== 0) return
  // Leaving the button with the finger must not end it.
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  set(true)
}
onBeforeUnmount(() => set(false))
</script>

<template>
  <button
    type="button"
    class="flex min-w-0 flex-1 touch-none select-none items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition-colors phone:min-h-11"
    :class="active ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-white'"
    :aria-pressed="active"
    @pointerdown="press"
    @pointerup="set(false)"
    @pointercancel="set(false)"
    @lostpointercapture="set(false)"
    @keydown.space.enter.prevent="set(true)"
    @keyup.space.enter.prevent="set(false)"
    @blur="set(false)"
    @contextmenu.prevent.stop
  ><slot /></button>
</template>
