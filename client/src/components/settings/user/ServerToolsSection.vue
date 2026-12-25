<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText } from '../../../utils/accessTypes'

const chatStore = useChatStore()
const adminKeyInput = ref('')

const result = ref('')
const error = ref('')

const handleAdminKeySubmit = async () => {
  const key = adminKeyInput.value.trim()
  if (!key) return
  adminKeyInput.value = ''
  result.value = error.value = ''
  try {
    const granted = await chatStore.request('submit_admin_key', { key }, (message) => message.type === 'role_updated' ? message.payload.granted?.name ?? 'Admin' : null)
    result.value = `You now have the role ${granted}.`
  } catch (reason) {
    error.value = errorText(reason)
  }
}
</script>

<template>
  <div class="space-y-6 max-w-2xl">
    <div class="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-5 shadow-xs">
      <h3 class="flex items-center gap-2 text-sm font-bold text-indigo-400 uppercase tracking-widest mb-3">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
        Admin or Privilege Key
      </h3>
      <p class="text-sm text-indigo-300 mb-4">Enter the admin key of a new server to manage it, or a privilege key to get the role that belongs to it.</p>

      <div class="flex gap-3">
        <input v-model="adminKeyInput" @keyup.enter="handleAdminKeySubmit" type="password" class="min-w-0 flex-1 bg-zinc-950 text-white p-2.5 rounded-lg border border-indigo-500/30 focus:outline-hidden focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 transition-all font-mono placeholder:font-sans" placeholder="Enter key" aria-label="Admin or privilege key" autocomplete="off" />
        <button @click="handleAdminKeySubmit" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-lg font-medium transition-colors duration-200 shadow-xs">Use key</button>
      </div>
      <p v-if="error" role="alert" class="mt-3 text-sm text-red-400">{{ error }}</p>
      <p v-else-if="result" role="status" class="mt-3 text-sm text-emerald-300">{{ result }}</p>
    </div>
  </div>
</template>
