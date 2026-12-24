<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore, type ModerationDeleteMode, type User } from '../../stores/chat'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ user: User; action: 'kick' | 'ban' }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const reason = ref('')
const deleteMode = ref<ModerationDeleteMode>('none')
const blacklistIdentity = ref(true)
const blacklistIp = ref(false)
const canSubmit = computed(() => props.action === 'kick' || blacklistIdentity.value || blacklistIp.value)
const targetIp = computed(() => chatStore.memberIps[props.user.id] || null)

const submit = () => {
  if (!canSubmit.value) return
  const options = { reason: reason.value, deleteMode: deleteMode.value, deleteHours: deleteMode.value === 'hours' ? 1 : undefined }
  if (props.action === 'kick') chatStore.kickMember(props.user.id, options)
  else chatStore.banMember(props.user.id, { ...options, blacklistIdentity: blacklistIdentity.value, blacklistIp: blacklistIp.value })
  emit('close')
}
</script>

<template>
  <DialogFrame
    :title="`${action === 'ban' ? 'Ban member' : 'Kick member'}: ${user.username}`"
    :description="action === 'ban' ? 'This user will lose access to the server.' : 'This user will be removed from the server session.'"
    @close="emit('close')"
  >
    <div class="space-y-4">
      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Reason (optional)</label>
        <div class="relative bg-zinc-900 border border-white/5 rounded-lg focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
          <textarea
            v-model="reason"
            rows="3"
            class="w-full bg-transparent text-white p-2.5 focus:outline-hidden text-sm placeholder:text-zinc-600 font-medium resize-none shadow-xs"
            placeholder="Enter moderation reason"
          />
        </div>
      </div>

      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Delete message history</label>
        <div class="relative bg-zinc-900 border border-white/5 rounded-lg focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
          <select
            v-model="deleteMode"
            class="w-full bg-transparent text-white p-2.5 outline-hidden text-sm font-medium appearance-none"
          >
            <option value="none" class="bg-zinc-900">Do not delete messages</option>
            <option value="hours" class="bg-zinc-900">Delete last hour of messages</option>
            <option value="all" class="bg-zinc-900">Delete all messages</option>
          </select>
        </div>
      </div>

      <div v-if="action === 'ban'" class="border border-white/5 rounded-xl p-4 bg-zinc-900/60 shadow-xs mt-2">
        <div class="text-xs font-bold text-zinc-300 uppercase tracking-wider mb-2">Blacklist options</div>
        <p class="text-[11px] font-medium text-zinc-500 mb-4">Select at least one blacklist target.</p>
        <label class="flex items-center gap-3 text-sm text-zinc-200 mb-3 cursor-pointer hover:text-white transition-colors">
          <input v-model="blacklistIdentity" type="checkbox" class="accent-indigo-500 w-4 h-4 bg-zinc-950 border-white/10" />
          <span class="font-medium">Blacklist account identity</span>
        </label>
        <label class="flex items-center gap-3 text-sm text-zinc-200 mb-4 cursor-pointer hover:text-white transition-colors">
          <input v-model="blacklistIp" type="checkbox" class="accent-indigo-500 w-4 h-4 bg-zinc-950 border-white/10" />
          <span class="font-medium">Blacklist current IP</span>
        </label>
        <p class="text-xs font-medium text-zinc-500 bg-zinc-950/50 p-2 rounded-sm border border-white/5 inline-block">
          Target IP:
          <span class="text-zinc-300">{{ targetIp || 'Unavailable' }}</span>
        </p>
        <p v-if="!canSubmit" class="text-[11px] font-bold text-red-400 mt-3 flex items-center gap-1.5"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>Select identity and/or IP blacklist for ban.</p>
      </div>
    </div>
    <template #actions>
      <button type="button" class="text-zinc-400 hover:text-white text-sm font-medium transition-colors" @click="emit('close')">Cancel</button>
      <button
        type="button"
        class="text-white px-5 py-2 rounded-lg font-medium shadow-xs transition-colors disabled:opacity-50"
        :class="action === 'ban' ? 'bg-red-500 enabled:hover:bg-red-600' : 'bg-indigo-600 enabled:hover:bg-indigo-500'"
        :disabled="!canSubmit"
        @click="submit"
      >Confirm {{ action === 'ban' ? 'Ban' : 'Kick' }}</button>
    </template>
  </DialogFrame>
</template>
