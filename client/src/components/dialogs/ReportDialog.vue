<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore, type Message, type User } from '../../stores/chat'
import { useMessageTextStore } from '../../stores/messageText'
import ActionDialog from './ActionDialog.vue'
import DialogField from './DialogField.vue'

const props = defineProps<{ user: User; message?: Message }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const messageText = useMessageTextStore()
const reason = ref('')

const run = async () => {
  await chatStore.request('report_member', { reason: reason.value, ...(props.message ? { message_id: props.message.id } : { user_id: props.user.id }) }, (answer) =>
    answer?.type === 'complaint_sent' && answer.payload?.user_id === props.user.id ? true : null)
}
</script>

<template>
  <ActionDialog
    :title="`${message ? 'Report message of' : 'Report'} ${user.username}`"
    description="The moderators of this server will see your name and what you write. The reported member will not be told."
    action="Send report"
    danger
    :disabled="!reason.trim()"
    :run="run"
    @close="emit('close')"
  >
    <blockquote v-if="message?.content" class="line-clamp-4 break-words border-l-2 border-zinc-700 pl-3 text-sm text-zinc-400">{{ messageText.toPlain(message.content) }}</blockquote>
    <DialogField v-slot="{ id, fieldClass }" label="What is wrong?">
      <textarea :id="id" v-model="reason" rows="4" maxlength="512" autofocus :class="fieldClass" class="resize-none" />
    </DialogField>
  </ActionDialog>
</template>
