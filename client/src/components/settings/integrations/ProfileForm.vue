<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { errorText } from '../../../utils/accessTypes'
import DialogField from '../../dialogs/DialogField.vue'
import PicturePicker from './PicturePicker.vue'

export type IntegrationProfile = { name: string; avatar?: string | null }

/** Name and picture of a webhook or bot, for a new one or an existing one. */
const props = defineProps<{
  label: string
  action: string
  maxLength: number
  placeholder?: string
  /** What it has now. */
  current?: { name: string; picture: string | null }
  save: (profile: IntegrationProfile) => Promise<unknown>
}>()
const emit = defineEmits<{ cancel: [] }>()
defineSlots<{ default?(): unknown }>()

const name = ref(props.current?.name ?? '')
const picture = ref<string | null>(props.current?.picture ?? null)
const busy = ref(false)
const error = ref('')

const form = ref<HTMLFormElement | null>(null)
// The button that opened it is gone, and with it the focus.
onMounted(() => { if (props.current) form.value?.querySelector<HTMLElement>('input[type=text]')?.focus() })

const submit = async () => {
  if (busy.value || !name.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    const isSame = picture.value === (props.current?.picture ?? null)
    await props.save({ name: name.value.trim(), ...(isSame ? {} : { avatar: picture.value }) })
    if (props.current) return
    name.value = ''
    picture.value = null
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form ref="form" class="space-y-4 rounded-xl border border-white/5 bg-zinc-900/60 p-4" @submit.prevent="submit" @keydown.esc="current && ($event.stopPropagation(), $event.preventDefault(), emit('cancel'))">
    <div class="flex items-end gap-4">
      <PicturePicker v-model="picture" :name="name || '?'" @problem="error = $event" />
      <DialogField v-slot="{ id, fieldClass }" class="min-w-0 flex-1" :label="label">
        <input :id="id" v-model="name" type="text" required autocomplete="off" :maxlength="maxLength" :placeholder="placeholder" :class="fieldClass" />
      </DialogField>
    </div>
    <slot />
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    <div class="flex gap-2">
      <button type="submit" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60" :disabled="busy || !name.trim()">{{ action }}</button>
      <button v-if="current" type="button" class="rounded-lg px-4 py-2 text-sm font-medium text-zinc-400 hover:text-white" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
