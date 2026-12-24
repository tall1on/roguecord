<script setup lang="ts">
import { useChatStore } from '../../../stores/chat'
import { userSettingsSection } from '../../../ui/settings'

const chatStore = useChatStore()

const connect = (address: string) => {
  chatStore.connect(address)
  userSettingsSection.value = null
}
</script>

<template>
  <div class="space-y-4 max-w-2xl">
    <div v-if="chatStore.savedConnections.length === 0" class="bg-zinc-900 border border-white/5 rounded-xl p-8 text-center text-zinc-500 shadow-xs flex flex-col items-center">
      <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" class="mb-3 text-zinc-700 hover:text-zinc-600 transition-colors" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg>
      <p>You have no saved server connections yet.</p>
    </div>

    <div v-for="connection in chatStore.savedConnections" :key="connection.id" class="bg-zinc-900 border border-white/5 hover:border-white/10 rounded-xl p-4 flex items-center justify-between gap-4 shadow-xs transition-colors group">
      <div class="min-w-0 flex flex-col">
        <div class="text-white font-bold tracking-wide truncate flex items-center gap-2">
          <span class="w-2 h-2 shrink-0 rounded-full" :class="chatStore.activeConnectionId === connection.id ? 'bg-green-500' : 'bg-zinc-600'"></span>
          {{ connection.name }}
        </div>
        <div class="text-xs text-zinc-500 truncate font-mono mt-0.5 ml-4">{{ connection.address }}</div>
      </div>

      <div class="flex shrink-0 items-center gap-2 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 touch:opacity-100! transition-opacity">
        <button @click="connect(connection.address)" class="px-3.5 py-1.5 rounded-lg bg-white text-black hover:bg-zinc-200 text-sm font-medium transition-colors shadow-xs">
          Connect
        </button>
        <button @click="chatStore.removeSavedConnection(connection.id)" class="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-400/10 text-sm font-medium transition-colors">
          Remove
        </button>
      </div>
    </div>
  </div>
</template>
