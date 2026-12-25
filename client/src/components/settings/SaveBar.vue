<script setup lang="ts">
import { ref, watch } from 'vue'

/** Appears under a settings page as soon as something was changed, with the answer of the server. */
const props = defineProps<{ dirty: boolean; saving: boolean; error: string; saved?: boolean }>()
const emit = defineEmits<{ save: []; discard: [] }>()

const showSaved = ref(false)
watch(() => props.saved, (saved, _, onCleanup) => {
  showSaved.value = saved
  if (!saved) return
  const timer = window.setTimeout(() => { showSaved.value = false }, 3000)
  onCleanup(() => window.clearTimeout(timer))
})
</script>

<template>
  <div v-if="dirty || error || showSaved" class="sticky -bottom-1 z-10 mt-5 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-xl border border-white/10 bg-zinc-900 p-3 shadow-xl">
    <p v-if="error" class="mr-auto min-w-0 text-sm text-rose-300" role="alert">{{ error }}</p>
    <p v-else-if="dirty" class="mr-auto text-sm text-amber-200">You have unsaved changes.</p>
    <p v-else class="mr-auto text-sm text-emerald-300" role="status">Saved.</p>
    <template v-if="dirty">
      <button type="button" class="min-h-9 px-3 text-sm font-medium text-zinc-400 transition-colors hover:text-white touch:min-h-11" :disabled="saving" @click="emit('discard')">Discard</button>
      <button type="button" class="min-h-9 rounded-lg bg-indigo-600 px-5 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50 touch:min-h-11" :disabled="saving" @click="emit('save')">{{ saving ? 'Saving…' : 'Save' }}</button>
    </template>
  </div>
</template>
