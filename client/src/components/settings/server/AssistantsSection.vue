<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText } from '../../../utils/accessTypes'
import CopyField from '../../common/CopyField.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'

type Settings = { open: boolean; channels: { id: string; name: string; type: string }[] }

const chat = useChatStore()
const mayOpen = computed(() => chat.currentUserHasPermission('manage_server_settings'))
const address = computed(() => `${chat.getServerUrl()}/api/mcp`)
const saved = ref<Settings | null>(null)
const open = ref(false)
const error = ref('')
const message = ref('')
const saving = ref(false)
const canSave = computed(() => !saving.value && !!saved.value && open.value !== saved.value.open)

const request = async (type: string, payload: object) => {
  const settings = await chat.request(type, payload, (answer) => answer.type === 'assistant_settings' ? answer.payload as Settings : null)
  saved.value = settings
  open.value = settings.open
}
onMounted(async () => {
  if (!mayOpen.value) return
  try {
    await request('get_assistant_settings', {})
  } catch (reason) {
    error.value = errorText(reason)
  }
})
const save = async () => {
  if (!canSave.value) return
  saving.value = true
  error.value = message.value = ''
  try {
    await request('update_assistant_settings', { open: open.value })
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
    <p class="text-sm text-zinc-400">AI assistants that know MCP, such as Claude, can use this server at this address.</p>
    <CopyField label="MCP address" :value="address" />
    <section class="rounded-xl border border-white/5 bg-zinc-900 p-5">
      <h3 class="text-sm font-medium text-zinc-200">As a bot</h3>
      <p class="mt-1 text-sm text-zinc-400">With the token of a bot, an assistant can read and write whatever the roles of that bot allow. Make one on the page Bots. What it reads leaves this server.</p>
    </section>
    <fieldset v-if="mayOpen" class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5" :disabled="!saved">
      <legend class="sr-only">Without a token</legend>
      <SettingsSwitch v-model="open" label="Let every assistant read public channels" description="Without a token or an account. Assistants can read and search what a new member without roles sees, but not write." />
      <div v-if="open && saved" class="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200">
        <p>Everybody who knows the address can then read these channels, with all old messages and the names of their authors. An invite or password is not needed for it.</p>
        <p v-if="!saved.channels.length" class="mt-2 text-zinc-300">There are none at the moment.</p>
        <ul v-else class="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto" aria-label="Channels that assistants can read">
          <li v-for="channel in saved.channels" :key="channel.id" class="max-w-full truncate rounded-md bg-zinc-950/60 px-2 py-0.5 text-xs text-zinc-200"># {{ channel.name }}</li>
        </ul>
        <p class="mt-2 text-xs text-zinc-400">To leave one out, take "View channel" or "Read message history" from the role that everybody has.</p>
      </div>
    </fieldset>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    <p v-else-if="message" role="status" class="text-sm text-emerald-300">{{ message }}</p>
    <button v-if="mayOpen" type="submit" class="rounded-lg bg-indigo-600 px-6 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300" :disabled="!canSave">Save</button>
  </form>
</template>
