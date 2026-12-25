<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore, type ModerationDeleteMode, type User } from '../../stores/chat'
import { useModerationStore } from '../../stores/moderation'
import { BAN_SPANS, formatSpan } from '../../utils/dateText'
import ActionDialog from './ActionDialog.vue'
import DialogField from './DialogField.vue'

const props = defineProps<{ user: User; action: 'kick' | 'ban' }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const moderation = useModerationStore()
const reason = ref('')
const deleteMode = ref<ModerationDeleteMode>('none')
const seconds = ref(0)
const blacklistIdentity = ref(true)
const blacklistIp = ref(false)
const canSubmit = computed(() => props.action === 'kick' || blacklistIdentity.value || blacklistIp.value)
const canViewIp = computed(() => chatStore.currentUserHasPermission('view_member_ips'))
const askedIp = ref<string | null>(null)
const targetIp = computed(() => askedIp.value || chatStore.memberIps[props.user.id] || null)

// The member list only brings addresses for those who had the right when they connected.
onMounted(async () => {
  if (props.action !== 'ban' || !canViewIp.value || !moderation.supported) return
  try {
    askedIp.value = await chatStore.request<string>('get_member_ip', { user_id: props.user.id }, (message) =>
      message?.type === 'member_ip' && message.payload?.user_id === props.user.id ? message.payload.ip ?? '' : null)
  } catch (error) {
    console.warn('Could not get the address:', error)
  }
})

const run = () => {
  const options = { reason: reason.value, deleteMode: deleteMode.value, deleteHours: deleteMode.value === 'hours' ? 1 : undefined }
  return props.action === 'kick'
    ? chatStore.kickMember(props.user.id, options)
    : chatStore.banMember(props.user.id, {
      ...options, blacklistIdentity: blacklistIdentity.value, blacklistIp: blacklistIp.value, duration_seconds: seconds.value || undefined
    })
}
</script>

<template>
  <ActionDialog
    :title="`${action === 'ban' ? 'Ban member' : 'Kick member'}: ${user.username}`"
    :description="action === 'ban' ? 'This user will lose access to the server.' : 'This user will be removed from the server session.'"
    :action="action === 'ban' ? 'Confirm Ban' : 'Confirm Kick'"
    :danger="action === 'ban'"
    :disabled="!canSubmit"
    :run="run"
    @close="emit('close')"
  >
    <DialogField v-slot="{ id, fieldClass }" label="Reason (optional)" :hint="moderation.supported ? 'The member can see it.' : ''">
      <textarea :id="id" v-model="reason" rows="3" maxlength="512" :class="fieldClass" class="resize-none" placeholder="Enter moderation reason" />
    </DialogField>

    <DialogField v-if="action === 'ban' && moderation.supported" v-slot="{ id, fieldClass }" label="Length">
      <select :id="id" v-model="seconds" :class="fieldClass">
        <option :value="0">Until somebody lifts it</option>
        <option v-for="span in BAN_SPANS" :key="span" :value="span">{{ formatSpan(span) }}</option>
      </select>
    </DialogField>

    <DialogField v-slot="{ id, fieldClass }" label="Delete message history">
      <select :id="id" v-model="deleteMode" :class="fieldClass">
        <option value="none">Do not delete messages</option>
        <option value="hours">Delete last hour of messages</option>
        <option value="all">Delete all messages</option>
      </select>
    </DialogField>

    <fieldset v-if="action === 'ban'" class="rounded-xl border border-white/5 bg-zinc-900/60 p-4 shadow-xs">
      <legend class="sr-only">What to ban</legend>
      <p class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-300" aria-hidden="true">What to ban</p>
      <label class="flex cursor-pointer items-center gap-3 py-1.5 text-sm font-medium text-zinc-200 transition-colors hover:text-white">
        <input v-model="blacklistIdentity" type="checkbox" class="h-4 w-4 accent-indigo-500" />Account identity
      </label>
      <label class="flex cursor-pointer items-center gap-3 py-1.5 text-sm font-medium text-zinc-200 transition-colors hover:text-white">
        <input v-model="blacklistIp" type="checkbox" class="h-4 w-4 accent-indigo-500" />Current IP address
      </label>
      <p class="mt-2 text-xs font-medium text-zinc-500">
        Target IP: <span class="text-zinc-300">{{ targetIp || (canViewIp ? 'Unavailable' : 'Hidden without the right to see IP addresses') }}</span>
      </p>
      <p v-if="!canSubmit" class="mt-3 text-xs font-bold text-red-400" role="alert">Select at least one of them.</p>
    </fieldset>
  </ActionDialog>
</template>
