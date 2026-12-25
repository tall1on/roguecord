<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTouchPhone } from '../../composables/usePhoneLayout'
import { useChatStore, type Message } from '../../stores/chat'
import { MAX_MESSAGE_LENGTH } from '../../stores/chat/messages'
import { editedMessageId } from '../../ui/messageTools'

const props = defineProps<{ message: Message }>()

const chatStore = useChatStore()
const isTouchPhone = useTouchPhone()
const input = ref<HTMLTextAreaElement | null>(null)
const text = ref(props.message.content)
const saving = ref(false)
const error = ref('')

const fitHeight = () => {
  if (!input.value) return
  input.value.style.height = 'auto'
  input.value.style.height = `${input.value.scrollHeight + 2}px`
}

onMounted(() => {
  fitHeight()
  input.value?.focus()
  input.value?.setSelectionRange(text.value.length, text.value.length)
  input.value?.scrollIntoView({ block: 'nearest' })
})

const close = () => {
  if (editedMessageId.value === props.message.id) editedMessageId.value = null
  void nextTick(() => document.querySelector<HTMLElement>('[data-message-composer] :is(textarea, input:not([type="file"]))')?.focus({ preventScroll: true }))
}
// Another channel was opened, or the message is gone.
onBeforeUnmount(() => { if (editedMessageId.value === props.message.id) editedMessageId.value = null })

const save = async () => {
  if (saving.value) return
  const content = text.value.trim()
  if (content === props.message.content.trim()) return close()
  if (!content && !props.message.attachments?.length) {
    error.value = 'A message needs some text. To remove it, delete the message.'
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

const onKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key === 'Enter' && !event.shiftKey && !isTouchPhone.value) {
    event.preventDefault()
    void save()
  }
}
</script>

<template>
  <form class="my-1" @submit.prevent="save" @contextmenu.stop>
    <textarea
      ref="input"
      v-model="text"
      rows="1"
      :maxlength="MAX_MESSAGE_LENGTH"
      class="custom-scrollbar block max-h-[40vh] w-full resize-none rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-[14px] leading-[1.35] text-zinc-200 outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
      aria-label="Edit message"
      :readonly="saving"
      @input="fitHeight"
      @keydown="onKeydown"
    ></textarea>
    <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
      <button type="submit" class="rounded-md bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 phone:py-2.5" :disabled="saving">Save</button>
      <button type="button" class="rounded-md px-3 py-1.5 font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white phone:py-2.5" @click="close">Cancel</button>
      <span v-if="!isTouchPhone" class="text-zinc-500">Enter saves, Escape cancels</span>
    </div>
    <p v-if="error" class="mt-1 text-xs text-red-400" role="alert">{{ error }}</p>
  </form>
</template>
