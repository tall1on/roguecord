<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTouchPhone } from '../../composables/usePhoneLayout'
import { useChatStore, type Message } from '../../stores/chat'
import { useMessageTextStore } from '../../stores/messageText'
import { editedMessageId } from '../../ui/messageTools'
import { MAX_MESSAGE_LENGTH } from '../../utils/messageText'
import MessageTextField from './MessageTextField.vue'

const props = defineProps<{ message: Message }>()

const chatStore = useChatStore()
const messageText = useMessageTextStore()
const isTouchPhone = useTouchPhone()
const form = ref<HTMLFormElement | null>(null)
// With names in place of ids.
const original = messageText.toEditable(props.message.content)
const text = ref(original)
const saving = ref(false)
const error = ref('')

onMounted(() => {
  const input = form.value?.querySelector('textarea')
  input?.focus()
  input?.setSelectionRange(text.value.length, text.value.length)
  form.value?.scrollIntoView({ block: 'nearest' })
})

const close = () => {
  if (editedMessageId.value === props.message.id) editedMessageId.value = null
  void nextTick(() => document.querySelector<HTMLElement>('[data-message-composer] :is(textarea, input:not([type="file"]))')?.focus({ preventScroll: true }))
}
// Another channel was opened, or the message is gone.
onBeforeUnmount(() => { if (editedMessageId.value === props.message.id) editedMessageId.value = null })

const save = async () => {
  if (saving.value) return
  if (text.value.trim() === original.trim()) return close()
  const content = messageText.toStored(text.value.trim())
  if (!content && !props.message.attachments?.length) {
    error.value = 'A message needs some text. To remove it, delete the message.'
    return
  }
  if (content.length > MAX_MESSAGE_LENGTH) {
    error.value = `${content.length - MAX_MESSAGE_LENGTH} characters too many. Messages can have at most ${MAX_MESSAGE_LENGTH}.`
    return
  }
  saving.value = true
  error.value = ''
  const { id, channel_id } = props.message
  try {
    await chatStore.request('edit_message', { channel_id, message_id: id, content }, ({ type, payload }) =>
      type === 'message_edit_success' && payload.message_id === id ? true : null)
    close()
  } catch (reason) {
    error.value = `Not saved: ${reason instanceof Error ? reason.message : 'unknown error'}`
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form ref="form" class="my-1" @submit.prevent="save" @contextmenu.stop @keydown.esc.stop>
    <div class="rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 focus-within:border-indigo-500/50 focus-within:ring-1 focus-within:ring-indigo-500/50">
      <MessageTextField v-model="text" :channel-id="message.channel_id" label="Edit message" :readonly="saving" @submit="save" @cancel="close" />
    </div>
    <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
      <button type="submit" class="rounded-md bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 phone:py-2.5" :disabled="saving">Save</button>
      <button type="button" class="rounded-md px-3 py-1.5 font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white phone:py-2.5" @click="close">Cancel</button>
      <span v-if="!isTouchPhone" class="text-zinc-500">Enter saves, Escape cancels</span>
    </div>
    <p v-if="error" class="mt-1 text-xs text-red-400" role="alert">{{ error }}</p>
  </form>
</template>
