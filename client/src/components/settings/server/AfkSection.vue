<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../../stores/chat'

const chat = useChatStore()
const channels = computed(() => chat.activeServerChannels.filter(({ type, temporary_owner_id }) => type === 'voice' && !temporary_owner_id))
const current = computed(() => channels.value.find(({ afk_minutes }) => afk_minutes != null))
const channelId = ref('')
const minutes = ref(10)
const error = ref('')
const status = ref('')
const saving = ref(false)

watch(() => [current.value?.id, current.value?.afk_minutes], () => {
  channelId.value = current.value?.id ?? ''
  minutes.value = current.value?.afk_minutes ?? 10
}, { immediate: true })
const hasChanges = computed(() => channelId.value !== (current.value?.id ?? '') || (!!channelId.value && minutes.value !== current.value?.afk_minutes))

const save = async () => {
  if (saving.value) return
  status.value = ''
  error.value = Number.isInteger(minutes.value) && minutes.value >= 1 && minutes.value <= 60 ? '' : 'The time has to be 1 to 60 minutes'
  if (error.value) return
  saving.value = true
  try {
    await chat.request('update_voice_afk', { channel_id: channelId.value || null, minutes: minutes.value },
      ({ type }) => type === 'voice_afk_updated' ? true : null)
    status.value = 'Saved'
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not save the settings'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="max-w-3xl space-y-5 rounded-xl border border-white/5 bg-zinc-900 p-5 shadow-xs" @submit.prevent="save">
    <p class="text-sm text-zinc-400">Members in a call who neither speak nor use the app are moved to this channel. Nobody can speak there. Drive channels are left alone.</p>
    <label class="block">
      <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">AFK channel</span>
      <select v-model="channelId" class="w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50">
        <option value="">Off</option>
        <option v-for="channel in channels" :key="channel.id" :value="channel.id">{{ channel.name }}</option>
      </select>
    </label>
    <label class="block" :class="channelId ? '' : 'opacity-50'">
      <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Minutes until then</span>
      <input v-model.number="minutes" type="number" inputmode="numeric" min="1" max="60" :disabled="!channelId" class="w-28 rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
    </label>
    <div class="flex items-center justify-end gap-3">
      <p v-if="error" class="min-w-0 flex-1 text-xs font-medium text-red-400" role="alert">{{ error }}</p>
      <p v-else-if="status && !hasChanges" class="min-w-0 flex-1 text-xs font-medium text-green-400" role="status">{{ status }}</p>
      <button type="submit" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="saving || !hasChanges">Save</button>
    </div>
  </form>
</template>
