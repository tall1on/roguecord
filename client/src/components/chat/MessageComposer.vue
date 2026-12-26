<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Send, Upload, X } from 'lucide-vue-next'
import { useFileDrop } from '../../composables/useFileDrop'
import { usePhonePane } from '../../composables/usePhonePane'
import { useChatStore, type Channel } from '../../stores/chat'
import { useComposerStore } from '../../stores/composer'
import { useSlowmodeStore } from '../../stores/slowmode'
import { useMessageTextStore } from '../../stores/messageText'
import { formatFileSize, getFolderFileIconClass, getReplyPreviewText } from '../../utils/chatViewCore'
import { getMenuSections, openedMenu, openMenu } from '../../ui/menus'
import { getFileIcon } from '../../utils/fileIcons'
import { canAttachFiles, getPostingProblem } from '../../utils/messageRights'
import { MAX_MESSAGE_LENGTH } from '../../utils/messageText'
import EmojiPickerPanel, { preloadEmojiPicker } from '../common/EmojiPickerPanel.vue'
import { nameWithBadge } from '../../utils/messageOrigins'
import SlowmodeNotice from './SlowmodeNotice.vue'
import StickerButton from './StickerButton.vue'
import MessageTextField from './MessageTextField.vue'

const props = defineProps<{ channel: Channel }>()

const { isPhone } = usePhonePane()
const chatStore = useChatStore()
const composer = useComposerStore()
const slowmode = useSlowmodeStore()
const messageText = useMessageTextStore()
/** Every channel keeps its own. */
const draft = computed(() => composer.getDraft(props.channel.id))
const postingProblem = computed(() => getPostingProblem(props.channel))
const mayAttach = computed(() => canAttachFiles(props.channel))
const fieldLabel = computed(() => props.channel.type === 'thread' ? `Message in “${props.channel.name}”` : `Message #${props.channel.name}`)
const messagePlaceholder = computed(() => postingProblem.value ?? fieldLabel.value)
const messageAttachmentInput = ref<HTMLInputElement | null>(null)
const textField = ref<InstanceType<typeof MessageTextField> | null>(null)
const messageEmojiPickerOpen = ref(false)
const messageEmojiPickerRef = ref<HTMLElement | null>(null)

const pendingAttachmentUploadSummary = computed(() => {
  const progressEntries = chatStore.pendingMessageUploadProgress
  if (!composer.isSending || !progressEntries?.length) {
    return null
  }

  const totalBytes = progressEntries.reduce((sum, entry) => sum + Math.max(entry.totalBytes, 0), 0)
  const loadedBytes = progressEntries.reduce((sum, entry) => sum + Math.min(Math.max(entry.loadedBytes, 0), Math.max(entry.totalBytes, 0)), 0)
  const percent = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0

  return {
    fileCount: progressEntries.length,
    loadedBytes,
    totalBytes,
    percent
  }
})

const onOpenMessageAttachmentPicker = () => {
  if (!mayAttach.value || composer.isSending) return
  messageAttachmentInput.value?.click()
}

/** With more than files to add, the + opens a menu. */
const addMenuButton = ref<HTMLButtonElement | null>(null)
const addSections = computed(() => getMenuSections('composer', { channel: props.channel }).filter(({ id }) => id !== 'files'))
const isAddMenuOpen = computed(() => openedMenu.value?.kind === 'composer')
/** A press on the button closes an open menu before the click arrives, which must not open it again. */
let wasAddMenuOpen = false
const onAddPress = () => { wasAddMenuOpen = isAddMenuOpen.value }
const openedByKeyboard = ref(false)
const onAdd = (event: MouseEvent) => {
  const byKeyboard = event.detail === 0
  if (!byKeyboard && wasAddMenuOpen) return
  if (!addSections.value.length) return onOpenMessageAttachmentPicker()
  const { left, top } = addMenuButton.value!.getBoundingClientRect()
  openMenu(new MouseEvent('contextmenu', { clientX: left, clientY: top - 8 }), 'composer', { channel: props.channel }, 'above')
  // Without a pointer, the focus goes along and comes back.
  openedByKeyboard.value = byKeyboard && isAddMenuOpen.value
  if (openedByKeyboard.value) void nextTick(() => document.querySelector<HTMLElement>('[role="menu"] button:enabled')?.focus())
}
watch(isAddMenuOpen, (isOpen) => {
  if (isOpen || !openedByKeyboard.value) return
  openedByKeyboard.value = false
  void nextTick(() => { if (document.activeElement === document.body) addMenuButton.value?.focus() })
})
watch(() => composer.fileRequest, (channelId) => {
  if (channelId !== props.channel.id) return
  composer.fileRequest = null
  onOpenMessageAttachmentPicker()
}, { flush: 'sync' })

const closeMessageEmojiPicker = () => {
  messageEmojiPickerOpen.value = false
}

const toggleMessageEmojiPicker = () => {
  if (postingProblem.value || composer.isSending) {
    return
  }

  messageEmojiPickerOpen.value = !messageEmojiPickerOpen.value
}

/** What the server gets: mentions are longer there than what is typed. */
const storedText = computed(() => messageText.toStored(draft.value.text.trim()))
const charactersLeft = computed(() => MAX_MESSAGE_LENGTH - storedText.value.length)
const COUNT_FROM = 200

const handleMessageEmojiSelection = (selection: { i?: string }) => {
  const emoji = selection.i
  if (!emoji) {
    return
  }

  textField.value?.insert(emoji)
  closeMessageEmojiPicker()
}

const appendPendingMessageAttachments = (files: FileList | File[]) => {
  const nextFiles = Array.from(files)
  if (nextFiles.length === 0) return
  draft.value.files = [...draft.value.files, ...nextFiles]
}

const onMessageAttachmentPicked = (event: Event) => {
  const target = event.target as HTMLInputElement | null
  if (target?.files?.length) {
    appendPendingMessageAttachments(target.files)
  }
  if (target) {
    target.value = ''
  }
}

const removePendingMessageAttachment = (index: number) => {
  draft.value.files = draft.value.files.filter((_, currentIndex) => currentIndex !== index)
}

const onMessageInputPaste = (event: ClipboardEvent) => {
  const files = Array.from(event.clipboardData?.files || [])
  if (files.length === 0 || !mayAttach.value) return
  event.preventDefault()
  appendPendingMessageAttachments(files)
}

const handleDocumentPointerDown = (event: PointerEvent) => {
  if (!messageEmojiPickerOpen.value) {
    return
  }

  const target = event.target
  if (!(target instanceof Node)) {
    return
  }

  if (messageEmojiPickerRef.value?.contains(target)) {
    return
  }

  closeMessageEmojiPicker()
}

const isDraggingFiles = useFileDrop({
  isAllowed: () => mayAttach.value && !composer.isSending,
  onFiles: (files) => {
    appendPendingMessageAttachments(files)
    textField.value?.focus()
  },
  onFolders: () => { draft.value.error = 'Folders cannot be sent, only files.' }
})

const writeAtCursor = (channelId: string, text: string) => {
  if (channelId === props.channel.id && !postingProblem.value && !composer.isSending) textField.value?.insert(text, true)
}
watch(postingProblem, (problem) => { composer.writeAtCursor = problem ? null : writeAtCursor }, { immediate: true })
onBeforeUnmount(() => { if (composer.writeAtCursor === writeAtCursor) composer.writeAtCursor = null })

watch([() => props.channel.id, () => composer.isSending, postingProblem], closeMessageEmojiPicker)
// Choosing "Reply" in the menu of a message continues in the input.
watch(() => draft.value.replyTo, (message) => { if (message) void nextTick(() => textField.value?.focus()) })

onMounted(() => document.addEventListener('pointerdown', handleDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', handleDocumentPointerDown))

const sendMessage = async () => {
  const { id: channelId } = props.channel
  const current = draft.value
  const text = storedText.value
  if (postingProblem.value || composer.isSending || slowmode.remaining(props.channel) || charactersLeft.value < 0 || (!text && !current.files.length)) return

  composer.isSending = true
  current.error = ''
  try {
    if (current.files.length) {
      await chatStore.sendMessageWithAttachments(channelId, text, current.files, current.replyTo?.id || null)
    } else if (!chatStore.sendMessage(channelId, text, current.replyTo?.id || null)) {
      throw new Error('You are not connected')
    }
    composer.clearDraft(channelId)
  } catch (error) {
    // Keep the draft, so that nothing has to be typed or picked again.
    current.error = `Not sent: ${error instanceof Error ? error.message : 'unknown error'}. Try again.`
  } finally {
    composer.isSending = false
    chatStore.clearPendingMessageUploadProgress()
  }
}
</script>

<template>
  <div class="p-4 pt-1 phone:p-3 phone:pt-1 shrink-0 bg-zinc-950 relative z-10">
    <div v-if="isDraggingFiles" class="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-zinc-950/80 p-6">
      <div class="flex max-w-full flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-indigo-400 bg-zinc-900 px-10 py-8 text-center">
        <Upload class="h-8 w-8 text-indigo-300" />
        <p class="max-w-full truncate font-semibold text-white">Drop files to add them to #{{ channel.name }}</p>
      </div>
    </div>
    <input
      ref="messageAttachmentInput"
      type="file"
      multiple
      class="hidden"
      @change="onMessageAttachmentPicked"
    />
    <div v-if="draft.replyTo" class="mb-2 flex items-start justify-between gap-3 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-2.5">
      <div class="min-w-0">
        <p class="text-xs font-semibold text-indigo-300">Replying to {{ nameWithBadge(draft.replyTo.user, 'Unknown User') }}</p>
        <p class="text-xs text-zinc-400 truncate">{{ getReplyPreviewText(draft.replyTo, messageText.namesIn([draft.replyTo.content || draft.replyTo.embed_text || ''])) }}</p>
      </div>
      <button
        type="button"
        class="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white transition-colors"
        aria-label="Cancel reply"
        @click="draft.replyTo = null"
      >
        <X class="w-4 h-4" />
      </button>
    </div>
    <div v-if="draft.files.length > 0" class="mb-2 space-y-2 rounded-lg border border-white/5 bg-zinc-900/40 p-2.5">
      <div
        v-for="(attachment, attachmentIndex) in draft.files"
        :key="`${attachment.name}-${attachment.size}-${attachmentIndex}`"
        class="flex items-center gap-3 rounded-md bg-zinc-900/70 px-3 py-2"
      >
        <component :is="getFileIcon(attachment.name)" class="w-4 h-4 shrink-0" :class="getFolderFileIconClass(attachment.name)" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm text-zinc-200">{{ attachment.name }}</p>
          <p class="text-xs text-zinc-500">{{ formatFileSize(attachment.size) }}</p>
        </div>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white transition-colors"
          @click="removePendingMessageAttachment(attachmentIndex)"
        >
          Remove
        </button>
      </div>
    </div>
    <div v-if="pendingAttachmentUploadSummary" class="mb-2 rounded-lg border border-indigo-500/20 bg-indigo-500/10 px-3 py-2.5">
      <div class="flex items-center justify-between gap-3 text-xs text-indigo-100">
        <span>
          Uploading {{ pendingAttachmentUploadSummary.fileCount }} {{ pendingAttachmentUploadSummary.fileCount === 1 ? 'attachment' : 'attachments' }}
        </span>
        <span>{{ pendingAttachmentUploadSummary.percent }}%</span>
      </div>
      <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div class="h-full rounded-full bg-indigo-400 transition-[width] duration-150" :style="{ width: `${pendingAttachmentUploadSummary.percent}%` }"></div>
      </div>
      <p class="mt-2 text-[11px] text-indigo-200/80">
        {{ formatFileSize(pendingAttachmentUploadSummary.loadedBytes) }} / {{ formatFileSize(pendingAttachmentUploadSummary.totalBytes) }}
      </p>
    </div>
    <div class="phone:relative bg-zinc-900/60 border border-white/5 rounded-lg py-2.5 px-3 phone:p-1.5 flex items-end gap-2.5 phone:gap-1.5 shadow-xs focus-within:ring-1 focus-within:ring-indigo-500/50 focus-within:border-indigo-500/30 transition-all duration-200 focus-within:bg-zinc-900/90" :class="postingProblem ? 'opacity-80' : ''">
      <button ref="addMenuButton" type="button" :aria-label="addSections.length ? 'Add to the message' : 'Attach files'" :aria-haspopup="addSections.length ? 'menu' : undefined" :aria-expanded="addSections.length ? isAddMenuOpen : undefined" class="w-8 h-8 phone:w-9 phone:h-9 rounded-full bg-zinc-800 flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-700 shrink-0 transition-colors disabled:opacity-50" :disabled="(!mayAttach && !addSections.length) || composer.isSending" :title="mayAttach || postingProblem || addSections.length ? undefined : 'You cannot attach files in this channel'" @pointerdown="onAddPress" @click="onAdd">
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path></svg>
      </button>
      <MessageTextField
        ref="textField"
        v-model="draft.text"
        class="my-1.5 phone:my-2"
        :channel-id="channel.id"
        :label="fieldLabel"
        :placeholder="messagePlaceholder"
        commands
        :disabled="!!postingProblem || composer.isSending"
        @paste="onMessageInputPaste"
        @submit="sendMessage"
      />
      <StickerButton :channel="channel" :disabled="!!postingProblem || composer.isSending" />
      <div ref="messageEmojiPickerRef" class="relative phone:static shrink-0">
        <button
          type="button"
          class="w-8 h-8 phone:w-9 phone:h-9 rounded-full bg-zinc-800/80 flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-700 transition-colors disabled:opacity-50"
          :disabled="!!postingProblem || composer.isSending"
          :aria-expanded="messageEmojiPickerOpen"
          aria-haspopup="dialog"
          aria-label="Open emoji picker"
          @pointerenter="preloadEmojiPicker"
          @focus="preloadEmojiPicker"
          @click="toggleMessageEmojiPicker"
        >
          <span v-twemoji="'😊'" class="text-base leading-none inline-flex items-center"></span>
        </button>

        <EmojiPickerPanel
          :open="messageEmojiPickerOpen"
          class="bottom-full right-0 mb-3"
          action="Close"
          with-custom
          @action="closeMessageEmojiPicker"
          @select="handleMessageEmojiSelection"
        />
      </div>
      <button
        v-if="isPhone"
        type="button"
        class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-indigo-600 text-white hover:bg-indigo-500 disabled:bg-transparent disabled:text-zinc-500"
        aria-label="Send message"
        :disabled="!!postingProblem || composer.isSending || (!draft.text.trim() && !draft.files.length) || charactersLeft < 0"
        @pointerdown.prevent
        @click="sendMessage"
      >
        <Send class="w-4 h-4" />
      </button>
    </div>
    <SlowmodeNotice :channel="channel" />
    <p v-if="charactersLeft <= COUNT_FROM" class="mt-1.5 text-right text-xs tabular-nums" :class="charactersLeft < 0 ? 'text-red-400' : 'text-zinc-500'">
      {{ charactersLeft < 0 ? `${-charactersLeft} too many. Messages can have at most ${MAX_MESSAGE_LENGTH} characters.` : `${charactersLeft} characters left` }}
    </p>
    <p v-if="draft.error" class="mt-2 text-xs text-red-400" role="alert">{{ draft.error }}</p>
  </div>
</template>
