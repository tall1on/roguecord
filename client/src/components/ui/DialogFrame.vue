<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'

withDefaults(defineProps<{
  title: string
  description?: string
  /** A width class. */
  width?: string
}>(), { description: '', width: 'w-[28rem]' })

const emit = defineEmits<{ close: [] }>()
defineSlots<{ default(): unknown; actions?(): unknown }>()

const titleId = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const pressedOutside = ref(false)

// A real dialog keeps the focus inside, closes with Escape and gives the focus back.
onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog
    ref="dialog"
    :aria-labelledby="titleId"
    class="m-auto max-h-[95vh] max-w-[95vw] overflow-visible rounded-xl border border-white/10 bg-zinc-950 p-0 text-zinc-300 shadow-2xl backdrop:bg-black/80"
    :class="width"
    @cancel.prevent="emit('close')"
    @keydown.esc.stop
    @mousedown="pressedOutside = $event.target === dialog"
    @click.self="pressedOutside && emit('close')"
  >
    <div class="flex max-h-[95vh] flex-col p-6 phone:p-4">
      <h2 :id="titleId" class="shrink-0 break-words text-xl font-bold tracking-tight text-white">{{ title }}</h2>
      <p v-if="description" class="mt-2 shrink-0 text-sm text-zinc-400">{{ description }}</p>
      <div class="custom-scrollbar -mx-1 mt-5 min-h-0 flex-1 overflow-y-auto px-1 pb-1"><slot /></div>
      <div v-if="$slots.actions" class="mt-6 flex shrink-0 flex-wrap justify-end gap-3 border-t border-white/5 pt-4"><slot name="actions" /></div>
    </div>
  </dialog>
</template>
