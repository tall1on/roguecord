<script setup lang="ts">
import { ref, useId } from 'vue'
import DialogFrame from '../ui/DialogFrame.vue'

/** A dialog that does one thing on the server, and stays open with the reason if that fails. */
const props = defineProps<{
  title: string
  description?: string
  /** Text of the button. */
  action: string
  danger?: boolean
  disabled?: boolean
  run: () => Promise<unknown>
}>()
const emit = defineEmits<{ close: [] }>()
defineSlots<{ default(): unknown; actions?(): unknown }>()

const formId = useId()
const busy = ref(false)
const error = ref('')

const submit = async (run = props.run) => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await run()
    emit('close')
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'This did not work'
  } finally {
    busy.value = false
  }
}
defineExpose({ submit })
</script>

<template>
  <DialogFrame :title="title" :description="description" @close="emit('close')">
    <form :id="formId" class="space-y-4" @submit.prevent="submit()">
      <slot />
      <p v-if="error" class="text-sm text-rose-300" role="alert">{{ error }}</p>
    </form>
    <template #actions>
      <slot name="actions" />
      <button type="button" class="px-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button
        type="submit"
        :form="formId"
        class="rounded-lg px-5 py-2 font-medium text-white shadow-xs transition-colors disabled:opacity-50"
        :class="danger ? 'bg-red-500 enabled:hover:bg-red-600' : 'bg-indigo-600 enabled:hover:bg-indigo-500'"
        :disabled="disabled || busy"
      >{{ action }}</button>
    </template>
  </DialogFrame>
</template>
