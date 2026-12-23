<script setup lang="ts">
const props = defineProps<{
  visible: boolean
  serverName: string
  serverAddress: string
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
}>()

const copyInviteLink = () => {
  navigator.clipboard.writeText(props.serverAddress)
  emit('update:visible', false)
}
</script>

<template>
  <div v-if="visible" class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs">
    <div class="bg-zinc-950 border border-white/10 p-6 rounded-xl shadow-2xl w-[400px] max-w-[95vw] max-h-[95vh] overflow-y-auto">
      <h2 class="text-xl font-bold text-white mb-2 break-words">Invite friends to {{ serverName }}</h2>
      <p class="text-zinc-400 mb-4 text-sm">Others can join by adding this address in their app.</p>

      <div class="mb-6">
        <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Server address</label>
        <div class="flex bg-zinc-900 border border-white/5 rounded-lg p-1 focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
          <input type="text" readonly :value="serverAddress" class="w-full bg-transparent text-white p-2 focus:outline-hidden text-sm" />
          <button @click="copyInviteLink" class="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-1.5 rounded-md text-sm font-medium transition-colors duration-200">
            Copy
          </button>
        </div>
      </div>

      <div class="flex justify-end pt-2 border-t border-white/5">
        <button @click="emit('update:visible', false)" class="text-zinc-400 hover:text-white font-medium text-sm phone:-mr-2 phone:p-2 transition-colors duration-200">Close</button>
      </div>
    </div>
  </div>
</template>
