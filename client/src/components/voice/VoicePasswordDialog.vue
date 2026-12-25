<script setup lang="ts">
import { ref } from 'vue'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { MAX_PASSWORD_LENGTH } from '../../utils/voiceChannels'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ channelId: string; channelName: string; wrong?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const control = useVoiceControlStore()
const password = ref('')

const join = () => {
  if (!password.value) return
  // A wrong password opens this again.
  control.joinWithPassword(props.channelId, password.value)
  emit('close')
}
</script>

<template>
  <DialogFrame title="Password needed" :description="`${channelName} has a password.`" width="w-96" @close="emit('close')">
    <form id="voice-password" @submit.prevent="join">
      <label class="block">
        <span class="mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400">Password</span>
        <input v-model="password" type="password" autofocus autocomplete="off" :maxlength="MAX_PASSWORD_LENGTH" class="w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium text-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500" />
      </label>
      <p v-if="wrong" class="mt-2 text-xs font-medium text-red-400" role="alert">That password was wrong.</p>
    </form>
    <template #actions>
      <button type="button" class="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Cancel</button>
      <button type="submit" form="voice-password" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50" :disabled="!password">Join</button>
    </template>
  </DialogFrame>
</template>
