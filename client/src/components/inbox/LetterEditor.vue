<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTouchPhone } from '../../composables/usePhoneLayout'
import { useChatStore } from '../../stores/chat'
import { editedLetter } from '../../ui/privateMessages'
import { findProblem, MAX_TEXT } from '../../utils/inboxContent'
import { letterKey, type Letter } from '../../utils/inboxTypes'
import MessageTextField from '../chat/MessageTextField.vue'

const props = defineProps<{ letter: Letter }>()
const { inbox } = useChatStore()
const isTouchPhone = useTouchPhone()
const key = letterKey(props.letter)
const text = ref(props.letter.text)
const field = ref<InstanceType<typeof MessageTextField>>()
const problem = computed(() => {
  const { members, image, file } = props.letter
  const found = findProblem({ text: text.value.trim(), image, file }, members)
  return found === 'empty' ? 'A message needs some text. To remove it, delete the message.'
    : found ? `This is too long. Messages can have about ${MAX_TEXT} characters.` : ''
})

const close = () => { if (editedLetter.value === key) editedLetter.value = null }
const save = () => {
  if (problem.value) return
  if (text.value.trim() !== props.letter.text) inbox.submit({ type: 'edit', key, text: text.value.trim() })
  close()
}
onMounted(() => field.value?.focus())
onBeforeUnmount(close)
</script>

<template>
  <form class="my-1" @submit.prevent="save" @contextmenu.stop @keydown.esc.stop>
    <div class="rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 focus-within:border-indigo-500/50 focus-within:ring-1 focus-within:ring-indigo-500/50">
      <MessageTextField ref="field" v-model="text" label="Edit message" @submit="save" @cancel="close" />
    </div>
    <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
      <button type="submit" class="rounded-md bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 phone:py-2.5" :disabled="!!problem">Save</button>
      <button type="button" class="rounded-md px-3 py-1.5 font-medium text-zinc-400 hover:bg-zinc-800 hover:text-white phone:py-2.5" @click="close">Cancel</button>
      <span v-if="!isTouchPhone" class="text-zinc-500">Enter saves, Escape cancels</span>
    </div>
    <p v-if="problem" class="mt-1 text-xs text-red-300" role="alert">{{ problem }}</p>
  </form>
</template>
