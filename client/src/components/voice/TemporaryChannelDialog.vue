<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore } from '../../stores/chat'
import { useWebRtcStore } from '../../stores/webrtc'
import { MAX_PASSWORD_LENGTH, MAX_USER_LIMIT } from '../../utils/voiceChannels'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ categoryId: string | null }>()
const emit = defineEmits<{ close: [] }>()
const chat = useChatStore()
const rtc = useWebRtcStore()
const name = ref(`${chat.currentUser?.username ?? 'My'}'s channel`.slice(0, 64))
const userLimit = ref(0)
const password = ref('')
const error = ref('')
const creating = ref(false)
const inputClass = 'w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-indigo-500'

const create = async () => {
  if (creating.value) return
  error.value = name.value.trim() ? '' : 'Channel name is required'
  if (error.value) return
  creating.value = true
  try {
    const channelId = await chat.request<string>('create_temporary_channel', {
      category_id: props.categoryId, name: name.value.trim(), user_limit: userLimit.value || 0, password: password.value || null
    }, ({ type, payload }) => type === 'temporary_channel_created' ? payload.channel_id : null)
    emit('close')
    chat.setActiveVoicePanel(channelId)
    void rtc.joinVoiceChannel(channelId)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Could not create the channel'
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <DialogFrame title="Create temporary channel" description="It belongs to you, and disappears when everybody has left it." @close="emit('close')">
    <form id="temporary-channel" class="space-y-5" @submit.prevent="create">
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Channel name</span>
        <input v-model="name" type="text" autofocus maxlength="64" :class="inputClass" />
      </label>
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">User limit</span>
        <input v-model.number="userLimit" type="number" inputmode="numeric" min="0" :max="MAX_USER_LIMIT" :class="inputClass" />
        <span class="mt-1.5 block text-xs text-zinc-500">0 is no limit.</span>
      </label>
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Password</span>
        <input v-model="password" type="password" autocomplete="new-password" :maxlength="MAX_PASSWORD_LENGTH" placeholder="Optional" :class="inputClass" />
      </label>
      <p v-if="error" class="text-xs font-medium text-red-400" role="alert">{{ error }}</p>
    </form>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="submit" form="temporary-channel" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="creating">Create and join</button>
    </template>
  </DialogFrame>
</template>
