<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText, type JoinMode } from '../../../utils/accessTypes'

const chatStore = useChatStore()
const options: { mode: JoinMode; label: string; description: string }[] = [
  { mode: 'open', label: 'Everyone with the address', description: 'No invite and no password needed.' },
  { mode: 'password', label: 'Server password', description: 'New members enter a password once. An invite works instead of it.' },
  { mode: 'invite', label: 'Only with an invite', description: 'New members need an invite from somebody who may create them.' }
]
const saved = ref<JoinMode | null>(null)
const mode = ref<JoinMode>('open')
const password = ref('')
const error = ref('')
const message = ref('')
const saving = ref(false)
const needsPassword = computed(() => mode.value === 'password' && saved.value !== 'password')
const canSave = computed(() => !saving.value && saved.value !== null && (mode.value !== saved.value || (mode.value === 'password' && !!password.value))
  && (!needsPassword.value || !!password.value))

const readMode = (answer: any) => answer.type === 'join_settings' ? answer.payload.mode as JoinMode : null

onMounted(async () => {
  try {
    saved.value = mode.value = await chatStore.request('get_join_settings', {}, readMode)
  } catch (reason) {
    error.value = errorText(reason)
  }
})

const save = async () => {
  if (!canSave.value) return
  saving.value = true
  error.value = message.value = ''
  try {
    saved.value = await chatStore.request('update_join_settings', { mode: mode.value, password: mode.value === 'password' && password.value ? password.value : null }, readMode)
    password.value = ''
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
    <p class="text-sm text-zinc-400">This is only about new members. Whoever joined before always gets in, unless they are banned.</p>
    <fieldset class="space-y-2" :disabled="saved === null">
      <legend class="sr-only">Who may join</legend>
      <label v-for="option in options" :key="option.mode" class="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors" :class="mode === option.mode ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-white/5 bg-zinc-900 hover:border-white/10'">
        <input v-model="mode" type="radio" name="join-mode" :value="option.mode" class="mt-0.5 size-4 accent-indigo-500" />
        <span>
          <span class="block text-sm font-medium text-white">{{ option.label }}</span>
          <span class="mt-1 block text-xs text-zinc-400">{{ option.description }}</span>
        </span>
      </label>
    </fieldset>
    <label v-if="mode === 'password'" class="block text-xs font-bold uppercase tracking-wider text-zinc-400">{{ saved === 'password' ? 'New password (empty keeps the old one)' : 'Password' }}
      <input v-model="password" type="text" autocomplete="off" spellcheck="false" minlength="4" maxlength="128" class="mt-2 w-full rounded-lg border border-white/10 bg-zinc-950 p-2.5 font-mono text-sm normal-case tracking-normal text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
      <span class="mt-2 block text-xs font-normal normal-case tracking-normal text-zinc-500">At least 4 characters. It is stored so that nobody can read it later, so write it down.</span>
    </label>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    <p v-else-if="message" role="status" class="text-sm text-emerald-300">{{ message }}</p>
    <button type="submit" class="rounded-lg bg-indigo-600 px-6 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300" :disabled="!canSave">Save</button>
  </form>
</template>
