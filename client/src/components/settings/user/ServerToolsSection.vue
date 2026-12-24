<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore } from '../../../stores/chat'

const chatStore = useChatStore()
const adminKeyInput = ref('')

const handleAdminKeySubmit = () => {
  if (adminKeyInput.value.trim()) {
    chatStore.submitAdminKey(adminKeyInput.value.trim())
    adminKeyInput.value = ''
  }
}
</script>

<template>
  <div class="space-y-6 max-w-2xl">
    <div class="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-5 shadow-xs">
      <h3 class="flex items-center gap-2 text-sm font-bold text-indigo-400 uppercase tracking-widest mb-3">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
        Admin Authentication
      </h3>
      <p class="text-sm text-indigo-300/70 mb-4">Enter an administrative key to gain access to server management features like creating channels and managing user permissions.</p>

      <div class="flex gap-3">
        <input v-model="adminKeyInput" @keyup.enter="handleAdminKeySubmit" type="password" class="min-w-0 flex-1 bg-zinc-950 text-white p-2.5 rounded-lg border border-indigo-500/30 focus:outline-hidden focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 transition-all font-mono placeholder:font-sans" placeholder="Enter admin key" />
        <button @click="handleAdminKeySubmit" class="bg-indigo-600 hover:bg-indigo-500 text-white px-5 rounded-lg font-medium transition-colors duration-200 shadow-xs">Authenticate</button>
      </div>
    </div>
  </div>
</template>
