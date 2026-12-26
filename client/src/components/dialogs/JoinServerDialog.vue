<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import { parseInviteCode } from '../../utils/inviteLink'
import DialogFrame from '../ui/DialogFrame.vue'

const chatStore = useChatStore()
const request = computed(() => chatStore.joinRequest)
const useInvite = ref(request.value?.mode === 'invite')
const value = ref('')
const waiting = computed(() => chatStore.isAuthPending || chatStore.isConnecting)
const serverName = computed(() => chatStore.savedConnections.find(({ address }) => address === request.value?.address)?.name ?? 'this server')

watch(() => request.value?.mode, (mode) => { if (mode === 'invite') useInvite.value = true })
const isPaused = computed(() => request.value?.reason === 'paused')
const switchKind = () => {
  useInvite.value = !useInvite.value
  value.value = ''
}

const submit = () => {
  if (isPaused.value) return chatStore.joinAgain()
  if (!value.value.trim() || waiting.value) return
  chatStore.joinWith(useInvite.value ? { code: parseInviteCode(value.value) } : { password: value.value })
}
</script>

<template>
  <DialogFrame :title="`Join ${serverName}`" :description="request?.reason === 'missing' || isPaused ? request?.message : ''" @close="chatStore.cancelJoining()">
    <form id="join-server" @submit.prevent="submit">
      <label v-if="!isPaused" class="block text-xs font-bold uppercase tracking-wider text-zinc-400">{{ useInvite ? 'Invite link or code' : 'Server password' }}
        <input
          :key="String(useInvite)"
          v-model="value"
          :type="useInvite ? 'text' : 'password'"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          autofocus
          class="mt-2 w-full rounded-lg border border-white/10 bg-zinc-900 p-2.5 font-mono text-sm normal-case tracking-normal text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50"
        />
      </label>
      <p v-if="request && request.reason !== 'missing' && !isPaused && !waiting" role="alert" class="mt-3 text-sm text-red-400">{{ request.message }}</p>
      <button v-if="request?.mode === 'password' && !isPaused" type="button" class="mt-4 text-sm font-medium text-indigo-300 hover:text-indigo-200" @click="switchKind">{{ useInvite ? 'Enter the password instead' : 'I have an invite' }}</button>
    </form>
    <template #actions>
      <button type="button" class="text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="chatStore.cancelJoining()">Cancel</button>
      <button type="submit" form="join-server" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60" :disabled="(!isPaused && !value.trim()) || waiting">{{ waiting ? 'Joining...' : isPaused ? 'Try again' : 'Join' }}</button>
    </template>
  </DialogFrame>
</template>
