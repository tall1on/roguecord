<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore, type User } from '../../stores/chat'
import { useModerationStore } from '../../stores/moderation'
import { formatMoment, formatSpan, TIMEOUT_SPANS } from '../../utils/dateText'
import ActionDialog from './ActionDialog.vue'
import DialogField from './DialogField.vue'

const props = defineProps<{ user: User }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const moderation = useModerationStore()
const dialog = ref<InstanceType<typeof ActionDialog> | null>(null)
const current = computed(() => moderation.timeouts.get(props.user.id))
const seconds = ref(600)
const reason = ref(current.value?.reason ?? '')

const send = (type: 'timeout_member' | 'remove_timeout', payload: object = {}) =>
  chatStore.request(type, { targetUserId: props.user.id, ...payload }, (message) =>
    message?.type === 'moderation_action_applied' && message.payload?.targetUserId === props.user.id ? true : null)
</script>

<template>
  <ActionDialog
    ref="dialog"
    :title="`Time out: ${user.username}`"
    :description="current ? `Timed out until ${formatMoment(current.until)}. A new length starts now.` : 'Until the end, this member can read but not write, react, upload or join calls.'"
    action="Time out"
    :run="() => send('timeout_member', { duration_seconds: seconds, reason })"
    @close="emit('close')"
  >
    <DialogField v-slot="{ id, fieldClass }" label="Length">
      <select :id="id" v-model="seconds" autofocus :class="fieldClass">
        <option v-for="span in TIMEOUT_SPANS" :key="span" :value="span">{{ formatSpan(span) }}</option>
      </select>
    </DialogField>
    <DialogField v-slot="{ id, fieldClass }" label="Reason (optional)" hint="The member can see it.">
      <textarea :id="id" v-model="reason" rows="3" maxlength="512" :class="fieldClass" class="resize-none" />
    </DialogField>
    <template v-if="current" #actions>
      <button type="button" class="mr-auto rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="dialog?.submit(() => send('remove_timeout'))">Remove timeout</button>
    </template>
  </ActionDialog>
</template>
