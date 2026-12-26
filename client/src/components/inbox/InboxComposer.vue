<script setup lang="ts">
import { Paperclip, RotateCw, Send, Smile, Upload, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useFileDrop } from '../../composables/useFileDrop'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { editedLetter, letterReplies } from '../../ui/privateMessages'
import { getFileIcon } from '../../utils/fileIcons'
import { formatFileSize } from '../../utils/fileSize'
import { prepareInboxImage } from '../../utils/imageWorkerClient'
import { findProblem, MAX_CAPTION, MAX_TEXT } from '../../utils/inboxContent'
import { fileLimits, summarizeLetter } from '../../utils/inboxRelays'
import { letterKey } from '../../utils/inboxTypes'
import MessageTextField from '../chat/MessageTextField.vue'
import EmojiPickerPanel, { preloadEmojiPicker } from '../common/EmojiPickerPanel.vue'

const props = defineProps<{ thread: string; title: string }>()
const { me, inbox, nameOf } = useInboxPeople()
const MAX_FILES = 10

const members = computed(() => props.thread.split(':'))
const others = computed(() => members.value.filter((id) => id !== me.value))
const blocked = computed(() => others.value.length === 1 && inbox.isBlocked(others.value[0]!) ? others.value[0]! : '')
const draft = computed({
  get: () => inbox.drafts.get(props.thread) ?? '',
  set: (value) => {
    if (value) inbox.drafts.set(props.thread, value)
    else inbox.drafts.delete(props.thread)
  }
})
const field = ref<InstanceType<typeof MessageTextField>>()
const pickerOpen = ref(false)
const picker = ref<HTMLElement>()
const fileInput = ref<HTMLInputElement>()
const error = ref('')

const reply = computed(() => {
  const ref = letterReplies.get(props.thread)
  const letter = inbox.find(ref)
  if (!ref || !letter || letter.deleted) return null
  return { ref, author: nameOf(letter.sender, letter), text: summarizeLetter(letter, letter.sender === me.value, inbox.texts.get(letterKey(letter))?.plain) }
})
watch(reply, (current) => { if (current) void nextTick(() => field.value?.focus()) })

// --- Files ---

/** Null while no shared server takes files. Then only small pictures can be sent, inside the message. */
const limits = computed(() => fileLimits(inbox.relays, others.value))
const files = ref<File[]>([])
const image = ref<string>()
const preparing = ref(false)
let request = 0
const clearImage = () => {
  request++
  image.value = undefined
  preparing.value = false
}
const attachSmallImage = async (file: File) => {
  clearImage()
  const token = request
  preparing.value = true
  try {
    const url = await prepareInboxImage(file)
    if (token === request) image.value = url
  } catch (reason) {
    if (token === request) error.value = reason instanceof Error ? reason.message : 'Could not attach this picture.'
  } finally {
    if (token === request) preparing.value = false
  }
}
const attach = (added: File[]) => {
  error.value = ''
  const [first] = added
  if (!first) return
  if (!limits.value) {
    if (/^image\/(png|jpeg|webp)$/.test(first.type)) return void attachSmallImage(first)
    error.value = 'No server that you share takes files right now. Only small pictures can be sent.'
    return
  }
  const { size } = limits.value
  const fitting = added.filter((file) => file.size > 0 && file.size <= size)
  if (fitting.length < added.length) error.value = added.some((file) => !file.size) ? 'Empty files cannot be sent.' : `Files can have at most ${formatFileSize(size)} here.`
  if (files.value.length + fitting.length > MAX_FILES) error.value = `At most ${MAX_FILES} files at once.`
  files.value = [...files.value, ...fitting].slice(0, MAX_FILES)
}
const pick = () => {
  attach([...fileInput.value?.files ?? []])
  fileInput.value!.value = ''
}
const paste = (event: ClipboardEvent) => {
  const pasted = [...event.clipboardData?.files ?? []]
  if (!pasted.length) return
  event.preventDefault()
  attach(pasted)
}
const isDragging = useFileDrop({
  isAllowed: () => !blocked.value,
  onFiles: (dropped) => {
    attach(dropped)
    field.value?.focus()
  },
  onFolders: () => { error.value = 'Folders cannot be sent, only files.' }
})
const uploads = computed(() => [...inbox.files.uploads.values()].filter(({ thread }) => thread === props.thread))

watch(() => props.thread, () => {
  clearImage()
  files.value = []
  error.value = ''
  pickerOpen.value = false
}, { flush: 'sync' })

// --- Sending ---

const text = computed(() => draft.value.trim())
const maxLength = computed(() => image.value ? MAX_CAPTION : MAX_TEXT)
const isTooLong = computed(() => text.value.length > maxLength.value || findProblem({ text: text.value, image: image.value }, members.value) === 'long')
const canSend = computed(() => !preparing.value && !isTooLong.value && (!!text.value || !!image.value || !!files.value.length))

const submit = () => {
  if (!canSend.value || blocked.value) return
  const answered = reply.value ? { ...reply.value.ref } : undefined
  if (files.value.length) {
    files.value.forEach((file, index) => inbox.files.upload(props.thread, file, index ? '' : text.value, index ? undefined : answered))
  } else inbox.submit({ type: 'send', members: [...members.value], text: text.value, image: image.value, reply: answered })
  clearImage()
  files.value = []
  error.value = ''
  pickerOpen.value = false
  draft.value = ''
  letterReplies.delete(props.thread)
  field.value?.focus()
}
const cancel = () => {
  if (pickerOpen.value) pickerOpen.value = false
  else letterReplies.delete(props.thread)
}
/** Like in channels: the arrow key in an empty field changes the last own message. */
const editLast = (event: KeyboardEvent) => {
  if (event.key !== 'ArrowUp' || draft.value || event.isComposing) return
  const last = [...inbox.threads.get(props.thread)?.items ?? []].reverse().find((letter) => letter.sender === me.value && !letter.deleted && !letter.call && !letter.imported)
  if (!last) return
  event.preventDefault()
  editedLetter.value = letterKey(last)
}

const insertEmoji = ({ i }: { i: string }) => {
  pickerOpen.value = false
  field.value?.insert(i)
}
const closePicker = (event: PointerEvent) => { if (!picker.value?.contains(event.target as Node)) pickerOpen.value = false }
onMounted(() => document.addEventListener('pointerdown', closePicker))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closePicker))

defineExpose({ focus: () => field.value?.focus() })
const buttonClass = 'shrink-0 rounded-lg p-2 text-zinc-400 transition-colors hover:bg-white/5 hover:text-white phone:p-2.5'
</script>

<template>
  <div v-if="blocked" class="mx-3 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/5 bg-zinc-800 px-4 py-3 text-sm text-zinc-300 sm:mx-5">
    You blocked {{ title }}.
    <button type="button" class="rounded-lg bg-zinc-700 px-3 py-1.5 font-medium text-white hover:bg-zinc-600 phone:py-2.5" @click="inbox.submit({ type: 'person', person: blocked, value: { blocked: false } })">Unblock</button>
  </div>
  <div v-else class="mx-3 mb-4 space-y-2 sm:mx-5 phone:mb-3">
    <div v-if="isDragging" class="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-zinc-950/80 p-6">
      <div class="flex max-w-full flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-indigo-400 bg-zinc-900 px-10 py-8 text-center">
        <Upload class="h-8 w-8 text-indigo-300" /><p class="max-w-full truncate font-semibold text-white">Drop files to send them to {{ title }}</p>
      </div>
    </div>
    <div v-for="upload in uploads" :key="upload.token" class="rounded-lg border border-white/5 bg-zinc-800/60 px-3 py-2">
      <div class="flex items-center gap-3 text-xs text-zinc-400">
        <component :is="getFileIcon(upload.file.name)" class="h-4 w-4 shrink-0 text-indigo-300" />
        <span class="min-w-0 flex-1 truncate text-zinc-200">{{ upload.file.name }}</span>
        <span v-if="upload.error" role="alert" class="text-red-300">{{ upload.error }}</span>
        <span v-else role="status">{{ upload.total ? `${Math.floor(upload.loaded / upload.total * 100)}% sent` : 'Encrypting…' }}</span>
        <button v-if="upload.error" type="button" class="p-1 hover:text-white" aria-label="Try again" title="Try again" @click="inbox.files.retry(upload.token)"><RotateCw class="h-4 w-4" /></button>
        <button type="button" class="p-1 hover:text-white" :aria-label="`Do not send ${upload.file.name}`" title="Cancel" @click="inbox.files.cancel(upload.token)"><X class="h-4 w-4" /></button>
      </div>
      <div v-if="!upload.error" class="mt-2 h-1 overflow-hidden rounded-full bg-white/10"><div class="h-full bg-indigo-400 transition-[width]" :style="{ width: `${upload.total ? upload.loaded / upload.total * 100 : 0}%` }"></div></div>
    </div>
    <div v-if="reply" class="flex items-center gap-3 rounded-lg border border-indigo-500/20 bg-indigo-500/5 py-1.5 pl-3 pr-1.5 text-xs">
      <span class="min-w-0 flex-1 truncate text-zinc-400"><strong class="text-indigo-300">Replying to {{ reply.author }}</strong> {{ reply.text }}</span>
      <button type="button" class="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white phone:p-2.5" aria-label="Cancel reply" @click="letterReplies.delete(thread)"><X class="h-4 w-4" /></button>
    </div>
    <div v-if="files.length" class="flex flex-wrap gap-2">
      <span v-for="(file, index) in files" :key="index" class="flex max-w-full items-center gap-2 rounded-lg border border-white/5 bg-zinc-800/60 py-1 pl-3 pr-1 text-xs text-zinc-200">
        <component :is="getFileIcon(file.name)" class="h-4 w-4 shrink-0 text-indigo-300" /><span class="truncate">{{ file.name }}</span><span class="shrink-0 text-zinc-500">{{ formatFileSize(file.size) }}</span>
        <button type="button" class="rounded p-1.5 text-zinc-400 hover:text-white phone:p-2.5" :aria-label="`Remove ${file.name}`" @click="files = files.filter((_, other) => other !== index)"><X class="h-3.5 w-3.5" /></button>
      </span>
      <p v-if="limits" class="w-full text-[11px] text-zinc-500">Encrypted on this device. The server keeps a file for up to {{ limits.days }} {{ limits.days === 1 ? 'day' : 'days' }}, or until everybody has it.</p>
    </div>
    <div v-if="image || preparing" class="flex items-center gap-3 text-xs text-zinc-400">
      <img v-if="image" :src="image" alt="Attachment preview" class="max-h-20 max-w-24 rounded-lg" />
      <span v-if="preparing" role="status">Preparing picture…</span>
      <button type="button" aria-label="Remove picture" class="p-2 hover:text-white" @click="clearImage"><X class="h-4 w-4" /></button>
    </div>
    <p v-if="error" role="alert" class="text-xs text-red-300">{{ error }}</p>
    <form class="relative flex items-end gap-1 rounded-xl border border-white/5 bg-zinc-800 p-2 focus-within:border-indigo-400/50" @submit.prevent="submit">
      <input ref="fileInput" hidden type="file" :multiple="!!limits" :accept="limits ? undefined : 'image/png,image/jpeg,image/webp'" @change="pick" />
      <button type="button" :title="limits ? 'Attach files' : 'Attach a picture'" :aria-label="limits ? 'Attach files' : 'Attach a picture'" :class="buttonClass" @click="fileInput?.click()"><Paperclip :size="19" /></button>
      <MessageTextField ref="field" v-model="draft" class="my-2 px-1" label="Private message" :placeholder="`Message ${title}`" @paste="paste" @submit="submit" @cancel="cancel" @keydown="editLast" />
      <span v-if="text.length > maxLength - 200 || isTooLong" class="self-center text-xs tabular-nums" :class="isTooLong ? 'text-red-300' : 'text-zinc-500'" role="status">{{ maxLength - text.length }}</span>
      <div ref="picker" class="static shrink-0">
        <EmojiPickerPanel class="bottom-full right-0 mb-2" :open="pickerOpen" action="Close" @action="pickerOpen = false" @select="insertEmoji" />
        <button type="button" title="Pick an emoji" aria-label="Pick an emoji" :aria-expanded="pickerOpen" :class="buttonClass" @pointerenter="preloadEmojiPicker" @click="pickerOpen = !pickerOpen"><Smile :size="19" /></button>
      </div>
      <button type="submit" aria-label="Send" class="shrink-0 rounded-lg bg-indigo-600 p-2.5 text-white hover:bg-indigo-500 disabled:bg-transparent disabled:text-zinc-500" :disabled="!canSend"><Send :size="16" /></button>
    </form>
  </div>
</template>
