<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText } from '../../../utils/accessTypes'
import SettingsSwitch from '../user/SettingsSwitch.vue'

type Limit = { min: number; max: number }
type Settings = { files: boolean; calls: boolean; file_size: number; file_quota: number; file_days: number }
type NumberKey = 'file_size' | 'file_quota' | 'file_days'

const chatStore = useChatStore()
const saved = ref<Settings & { limits: Record<NumberKey, Limit> } | null>(null)
const settings = reactive<Settings>({ files: false, calls: false, file_size: 25, file_quota: 250, file_days: 30 })
const fields: { key: NumberKey; label: string; hint: string; unit: string }[] = [
  { key: 'file_size', label: 'Largest file', hint: 'For one file.', unit: 'MB' },
  { key: 'file_quota', label: 'Space for each member', hint: 'For everything they sent that is still waiting here.', unit: 'MB' },
  { key: 'file_days', label: 'Keep files for', hint: 'They go earlier when everybody has them.', unit: 'days' }
]
const error = ref('')
const message = ref('')
const saving = ref(false)
const canSave = computed(() => !saving.value && !!saved.value && (Object.keys(settings) as (keyof Settings)[]).some((key) => settings[key] !== saved.value![key]))

const read = (answer: any) => answer.type === 'inbox_settings' ? answer.payload as NonNullable<typeof saved.value> : null
const apply = (next: NonNullable<typeof saved.value>) => {
  saved.value = next
  const { limits: _limits, ...values } = next
  Object.assign(settings, values)
}
onMounted(async () => {
  try {
    apply(await chatStore.request('get_inbox_settings', {}, read))
  } catch (reason) {
    error.value = errorText(reason)
  }
})
const save = async () => {
  if (!canSave.value) return
  saving.value = true
  error.value = message.value = ''
  try {
    apply(await chatStore.request('update_inbox_settings', { ...settings }, read))
    message.value = 'Saved.'
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="max-w-2xl space-y-5 pb-6" @submit.prevent="save">
    <p class="text-sm text-zinc-400">Private messages are encrypted from device to device. This server only passes on what it cannot read: it sees who, when and how much.</p>
    <fieldset class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5" :disabled="!saved">
      <legend class="sr-only">Files</legend>
      <SettingsSwitch v-model="settings.files" label="Pass on files" description="Encrypted files wait in the data folder of this server, also if other files are in S3 storage." />
      <div v-if="settings.files && saved" class="grid gap-4 sm:grid-cols-3">
        <label v-for="field in fields" :key="field.key" class="block text-sm font-medium text-zinc-200">{{ field.label }}
          <span class="mt-1.5 flex items-center gap-2"><input v-model.number="settings[field.key]" type="number" required :min="saved.limits[field.key].min" :max="saved.limits[field.key].max" class="w-full rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" /><span class="text-xs text-zinc-400">{{ field.unit }}</span></span>
          <span class="mt-1.5 block text-xs font-normal text-zinc-500">{{ field.hint }}</span>
        </label>
      </div>
    </fieldset>
    <fieldset class="rounded-xl border border-white/5 bg-zinc-900 p-5" :disabled="!saved">
      <legend class="sr-only">Calls</legend>
      <SettingsSwitch v-model="settings.calls" label="Pass on calls" description="For calls between two members outside of channels. Their sound and pictures go through this server, encrypted, and use its bandwidth." />
    </fieldset>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    <p v-else-if="message" role="status" class="text-sm text-emerald-300">{{ message }}</p>
    <button type="submit" class="rounded-lg bg-indigo-600 px-6 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300" :disabled="!canSave">Save</button>
  </form>
</template>
