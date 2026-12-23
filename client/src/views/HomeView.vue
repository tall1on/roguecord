<script setup lang="ts">
import { defineAsyncComponent, ref, shallowRef, computed, watch, nextTick, onMounted, onBeforeUnmount, type Component } from 'vue'
import { Archive, Code2, Copy, File, FileText, Film, Folder, Image, Music2, Reply, Send, Trash2, Upload, Users, X } from 'lucide-vue-next'
import EmojiPickerPanel, { preloadEmojiPicker } from '../components/common/EmojiPickerPanel.vue'
import AppAvatar from '../components/common/AppAvatar.vue'
import { useChatStore, type Message, type FolderChannelFile } from '../stores/chat'
import {
  buildMessageViewEntries,
  createChatViewRoleContext,
  formatFileSize,
  formatTime,
  getFolderFileCategory,
  getFolderFileIconClass,
  getReplyAuthorName,
  getReplyPreviewText,
  toChatViewMessage,
  type ChatViewEntry,
  type ChatViewMessageEntry,
  type ChatViewMessagesInput,
  type FolderFileCategory
} from '../utils/chatViewCore'
import { computeMessagesViewInWorker, isChatViewWorkerAvailable } from '../utils/chatViewWorkerClient'
import RougeCordMark from '../components/branding/RougeCordMark.vue'
import { openExternalUrl } from '../utils/openExternalUrl'
import { isTauri } from '../utils/isTauri'
import { keepMenuInView } from '../utils/menuPosition'
import PhoneBackButton from '../components/layout/PhoneBackButton.vue'
import { usePhonePane } from '../composables/usePhonePane'

const MessageAttachmentVideoPlayer = defineAsyncComponent(() => import('../components/chat/MessageAttachmentVideoPlayer.vue'))
const MessageReactionChip = defineAsyncComponent(() => import('../components/chat/MessageReactionChip.vue'))
const DriveTogetherPanel = defineAsyncComponent(() => import('../components/voice/DriveTogetherPanel.vue'))
const VoiceChannelPanel = defineAsyncComponent(() => import('../components/voice/VoiceChannelPanel.vue'))

type TwemojiPickerSelection = {
  i?: string
}

defineEmits<{ 'open-members': [] }>()

const { isPhone, closeContent } = usePhonePane()
const chatStore = useChatStore()
const messageInput = ref('')
const messagesContainer = ref<HTMLElement | null>(null)
const preserveScrollOnNextRender = ref(false)
const previousScrollHeight = ref(0)
const isFetchingOlderMessages = ref(false)
const folderFileInput = ref<HTMLInputElement | null>(null)
const messageAttachmentInput = ref<HTMLInputElement | null>(null)
const messageInputElement = ref<HTMLInputElement | null>(null)
const isUploadingFolderFile = ref(false)
const folderUploadError = ref<string | null>(null)
const folderViewMode = ref<'list' | 'tiles'>('list')
const pendingMessageAttachments = ref<File[]>([])
const isSendingMessage = ref(false)
const sendError = ref('')
const replyDraftMessage = ref<Message | null>(null)
const messageEmojiPickerOpen = ref(false)
const messageEmojiPickerRef = ref<HTMLElement | null>(null)
const MESSAGE_REACTION_OPTIONS = ['👍', '❤️', '😂', '😮', '🎉'] as const

const TOP_SCROLL_THRESHOLD_PX = 120
const BOTTOM_SCROLL_THRESHOLD_PX = 120

const activeTextChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'text' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && (c.type === 'text' || c.type === 'rss'))
})

const activeVoiceChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'voice' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && (c.type === 'voice' || c.type === 'drive'))
})

const activeFolderChannel = computed(() => {
  if (chatStore.activeMainPanel.type !== 'folder' || !chatStore.activeMainPanel.channelId) return null
  const channels = chatStore.channels || []
  return channels.find(c => c.id === chatStore.activeMainPanel.channelId && c.type === 'folder') || null
})

const activeFolderFiles = computed<FolderChannelFile[]>(() => {
  const channelId = activeFolderChannel.value?.id
  if (!channelId) return []
  return chatStore.folderFiles[channelId] || []
})

const canManageFolderFiles = computed(() => chatStore.currentUserHasPermission('manage_folder_files'))

const canUploadToFolder = computed(() => canManageFolderFiles.value)

type MessageContextMenuState = {
  visible: boolean
  x: number
  y: number
  message: Message | null
}

const messageContextMenu = ref<MessageContextMenuState>({
  visible: false,
  x: 0,
  y: 0,
  message: null
})
const messageContextMenuRef = ref<HTMLElement | null>(null)

const closeMessageContextMenu = () => {
  messageContextMenu.value = {
    visible: false,
    x: 0,
    y: 0,
    message: null
  }
}

const canDeleteMessage = (message: Message) => {
  const currentUserId = chatStore.currentUser?.id
  if (message.user_id === currentUserId) return true
  const author = chatStore.users.find((user) => user.id === message.user_id)
  return author ? chatStore.canManageTargetUser(author, 'manage_messages') : chatStore.currentUserHasPermission('manage_messages')
}

const canReplyToMessage = (message: Message) => {
  return Boolean(activeTextChannel.value) && !isReadOnlyRssChannel.value && message.channel_id === activeTextChannel.value?.id
}

const openMessageContextMenu = (event: MouseEvent, messageId: string) => {
  const message = chatStore.activeChannelMessages.find((entry) => entry.id === messageId) || null
  if (!message || (!canDeleteMessage(message) && !canReplyToMessage(message) && !canReactToMessage(message) && !canCopyMessage(message))) {
    closeMessageContextMenu()
    return
  }

  event.preventDefault()
  event.stopPropagation()

  messageContextMenu.value = { visible: true, x: event.clientX, y: event.clientY, message }
  void nextTick(() => {
    if (!messageContextMenuRef.value) return
    Object.assign(messageContextMenu.value, keepMenuInView(messageContextMenuRef.value, event.clientX, event.clientY))
  })
}

// The long press that opens this menu takes the place of selecting text on phones.
const canCopyMessage = (message: Message) => isPhone.value && Boolean(message.content?.trim())

const copyMessageFromContextMenu = async () => {
  const text = messageContextMenu.value.message?.content
  closeMessageContextMenu()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch (error) {
    console.warn('Could not copy the message:', error)
  }
}

const canReactToMessage = (message: Message) => {
  return Boolean(activeTextChannel.value) && !isReadOnlyRssChannel.value && message.channel_id === activeTextChannel.value?.id
}

const toggleMessageReaction = (message: Message, emoji: string) => {
  if (!canReactToMessage(message)) return
  chatStore.toggleMessageReaction(message.channel_id, message.id, emoji)
}

const toggleMessageReactionForEntry = (entry: ChatViewMessageEntry, emoji: string) => {
  if (!activeTextChannel.value || isReadOnlyRssChannel.value || entry.channelId !== activeTextChannel.value.id) return
  chatStore.toggleMessageReaction(entry.channelId, entry.messageId, emoji)
}

const toggleReactionFromContextMenu = (emoji: string) => {
  const message = messageContextMenu.value.message
  if (!message) return
  toggleMessageReaction(message, emoji)
  closeMessageContextMenu()
}

const startReplyFromContextMenu = () => {
  const message = messageContextMenu.value.message
  if (!message || !canReplyToMessage(message)) return
  replyDraftMessage.value = message
  closeMessageContextMenu()
}

const clearReplyDraft = () => {
  replyDraftMessage.value = null
}

const deleteMessageFromContextMenu = () => {
  const message = messageContextMenu.value.message
  const channelId = activeTextChannel.value?.id
  if (!message || !channelId || !canDeleteMessage(message)) return

  closeMessageContextMenu()
  chatStore.deleteMessage(channelId, message.id)
}

const onGlobalPointerDown = (event: MouseEvent) => {
  const target = event.target as Node | null
  if (messageContextMenu.value.visible && !messageContextMenuRef.value?.contains(target || null)) {
    closeMessageContextMenu()
  }
}

const onGlobalContextMenu = (event: MouseEvent) => {
  const target = event.target as Node | null
  if (messageContextMenu.value.visible && !messageContextMenuRef.value?.contains(target || null)) {
    closeMessageContextMenu()
  }
}

const onGlobalKeyDown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    closeMessageContextMenu()
  }
}

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onGlobalPointerDown)
  window.removeEventListener('contextmenu', onGlobalContextMenu)
  window.removeEventListener('keydown', onGlobalKeyDown)
})

onMounted(() => {
  window.addEventListener('mousedown', onGlobalPointerDown)
  window.addEventListener('contextmenu', onGlobalContextMenu)
  window.addEventListener('keydown', onGlobalKeyDown)
})

const isReadOnlyRssChannel = computed(() => {
  if (!activeTextChannel.value || activeTextChannel.value.type !== 'rss') {
    return false
  }

  return !chatStore.currentUserHasPermission('send_rss_messages')
})

const messagePlaceholder = computed(() => {
  if (!activeTextChannel.value) return ''
  if (isReadOnlyRssChannel.value) {
    return 'This RSS channel is read-only for your role'
  }
  return `Message #${activeTextChannel.value.name}`
})

const sendMessage = () => {
  if (isReadOnlyRssChannel.value) {
    return
  }

  void submitMessage()
}

const pendingAttachmentUploadSummary = computed(() => {
  const progressEntries = chatStore.pendingMessageUploadProgress
  if (!isSendingMessage.value || !progressEntries?.length) {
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
  if (isReadOnlyRssChannel.value || isSendingMessage.value) return
  messageAttachmentInput.value?.click()
}

const closeMessageEmojiPicker = () => {
  messageEmojiPickerOpen.value = false
}

const toggleMessageEmojiPicker = () => {
  if (isReadOnlyRssChannel.value || isSendingMessage.value) {
    return
  }

  messageEmojiPickerOpen.value = !messageEmojiPickerOpen.value
}

const insertEmojiIntoMessageDraft = async (emoji: string) => {
  const input = messageInputElement.value
  const currentValue = messageInput.value

  if (!input) {
    messageInput.value = `${currentValue}${emoji}`
    return
  }

  const selectionStart = input.selectionStart ?? currentValue.length
  const selectionEnd = input.selectionEnd ?? currentValue.length
  messageInput.value = `${currentValue.slice(0, selectionStart)}${emoji}${currentValue.slice(selectionEnd)}`

  await nextTick()

  const caretPosition = selectionStart + emoji.length
  input.focus()
  input.setSelectionRange(caretPosition, caretPosition)
}

const handleMessageEmojiSelection = (selection: TwemojiPickerSelection) => {
  const emoji = selection.i
  if (!emoji) {
    return
  }

  void insertEmojiIntoMessageDraft(emoji)
  closeMessageEmojiPicker()
}

const appendPendingMessageAttachments = (files: FileList | File[]) => {
  const nextFiles = Array.from(files)
  if (nextFiles.length === 0) return
  pendingMessageAttachments.value = [...pendingMessageAttachments.value, ...nextFiles]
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
  pendingMessageAttachments.value = pendingMessageAttachments.value.filter((_, currentIndex) => currentIndex !== index)
}

const onMessageInputPaste = (event: ClipboardEvent) => {
  const files = Array.from(event.clipboardData?.files || [])
  if (files.length === 0 || isReadOnlyRssChannel.value) return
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

watch(activeTextChannel, () => {
  closeMessageEmojiPicker()
})

watch(isSendingMessage, (value) => {
  if (value) {
    closeMessageEmojiPicker()
  }
})

watch(isReadOnlyRssChannel, (value) => {
  if (value) {
    closeMessageEmojiPicker()
  }
})

onMounted(() => {
  document.addEventListener('pointerdown', handleDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown)
})

const submitMessage = async () => {
  if (isReadOnlyRssChannel.value || !activeTextChannel.value || isSendingMessage.value) {
    return
  }

  const trimmedMessage = messageInput.value.trim()
  if (!trimmedMessage && pendingMessageAttachments.value.length === 0) {
    return
  }

  const { id: channelId, name: channelName } = activeTextChannel.value
  isSendingMessage.value = true
  sendError.value = ''
  try {
    if (pendingMessageAttachments.value.length > 0) {
      await chatStore.sendMessageWithAttachments(channelId, trimmedMessage, pendingMessageAttachments.value, replyDraftMessage.value?.id || null)
    } else if (!chatStore.sendMessage(channelId, trimmedMessage, replyDraftMessage.value?.id || null)) {
      throw new Error('You are not connected')
    }
    // Another channel has its own draft.
    if (activeTextChannel.value?.id !== channelId) return
    messageInput.value = ''
    pendingMessageAttachments.value = []
    clearReplyDraft()
  } catch (error) {
    // Keep the draft, so that nothing has to be typed or picked again.
    sendError.value = `Not sent to #${channelName}: ${error instanceof Error ? error.message : 'unknown error'}. Try again.`
  } finally {
    isSendingMessage.value = false
    chatStore.clearPendingMessageUploadProgress()
  }
}

const useTwitchWindow = isTauri() && window.location.origin === 'http://tauri.localhost'

const playTwitch = async (src: string) => {
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_twitch_player', { src })
  } catch (error) {
    console.error('Could not open Twitch player', error)
    await openExternalUrl(src)
  }
}

const openMessageAttachment = async (attachmentUrl: string | null | undefined, event: MouseEvent) => {
  const normalizedUrl = attachmentUrl?.trim()
  if (!normalizedUrl) {
    event.preventDefault()
    return
  }

  event.preventDefault()
  const opened = await openExternalUrl(normalizedUrl)
  if (!opened && !window.open(normalizedUrl, '_blank', 'noopener,noreferrer')) {
    window.location.href = normalizedUrl
  }
}

const openFolderUploadPicker = () => {
  folderUploadError.value = null
  folderFileInput.value?.click()
}

const onFolderFilePicked = async (event: Event) => {
  const target = event.target as HTMLInputElement | null
  const file = target?.files?.[0] || null
  const channelId = activeFolderChannel.value?.id
  if (!file || !channelId || !canUploadToFolder.value) {
    if (target) target.value = ''
    return
  }

  isUploadingFolderFile.value = true
  folderUploadError.value = null
  try {
    await chatStore.uploadFolderFile(channelId, file)
  } catch (error) {
    folderUploadError.value = error instanceof Error ? error.message : 'Failed to upload file'
  } finally {
    isUploadingFolderFile.value = false
    if (target) target.value = ''
  }
}

const requestFolderFileDownload = (fileId: string) => {
  const channelId = activeFolderChannel.value?.id
  if (!channelId) return
  chatStore.downloadFolderFile(channelId, fileId)
}

const requestFolderFileDelete = (fileId: string, fileName: string) => {
  const channelId = activeFolderChannel.value?.id
  if (!channelId || !canManageFolderFiles.value) return

  const confirmed = window.confirm(`Delete file \"${fileName}\"? This cannot be undone.`)
  if (!confirmed) return

  chatStore.deleteFolderFile(channelId, fileId)
}

const folderFileCategoryIcons: Record<FolderFileCategory, Component> = {
  image: Image,
  video: Film,
  audio: Music2,
  archive: Archive,
  code: Code2,
  text: FileText,
  pdf: FileText,
  generic: File
}

const getFolderFileIcon = (fileName: string) => folderFileCategoryIcons[getFolderFileCategory(fileName)]
const getFolderFileIconForCategory = (category: FolderFileCategory) => folderFileCategoryIcons[category]

const currentTimeMs = ref(Date.now())
let currentTimeRefreshTimer: ReturnType<typeof window.setInterval> | null = null
const refreshCurrentTime = () => {
  currentTimeMs.value = Date.now()
}
const onCurrentTimeVisibilityChange = () => {
  refreshCurrentTime()
}
const onCurrentTimeWindowFocus = () => {
  refreshCurrentTime()
}

onMounted(() => {
  refreshCurrentTime()
  currentTimeRefreshTimer = window.setInterval(refreshCurrentTime, 60_000)
  document.addEventListener('visibilitychange', onCurrentTimeVisibilityChange)
  window.addEventListener('focus', onCurrentTimeWindowFocus)
})

onBeforeUnmount(() => {
  if (currentTimeRefreshTimer !== null) {
    window.clearInterval(currentTimeRefreshTimer)
    currentTimeRefreshTimer = null
  }
  document.removeEventListener('visibilitychange', onCurrentTimeVisibilityChange)
  window.removeEventListener('focus', onCurrentTimeWindowFocus)
})

const messageViewInput = computed<ChatViewMessagesInput>(() => ({
  channelId: activeTextChannel.value?.id || '',
  messages: chatStore.activeChannelMessages.map((message) => toChatViewMessage(message)),
  now: currentTimeMs.value,
  embedParentHost: typeof window !== 'undefined' ? window.location.hostname : '',
  currentUserId: chatStore.currentUser?.id || null,
  roleContext: createChatViewRoleContext(chatStore.serverRoles)
}))

const syncMessageEntries = computed<ChatViewEntry[]>(() => buildMessageViewEntries(messageViewInput.value))
type WorkerMessageState = {
  generation: number
  channelId: string
  entries: ChatViewEntry[]
}
const workerMessageState = shallowRef<WorkerMessageState | null>(null)
const isWorkerMessagesAvailable = ref(isChatViewWorkerAvailable())
const messageWorkerRequestGeneration = ref(0)
let isHomeViewUnmounted = false

watch(
  messageViewInput,
  (input) => {
    const requestGeneration = ++messageWorkerRequestGeneration.value
    if (workerMessageState.value && workerMessageState.value.channelId !== input.channelId) {
      workerMessageState.value = null
    }
    if (!isWorkerMessagesAvailable.value || !input.channelId) {
      return
    }
    void computeMessagesViewInWorker(input)
      .then((entries) => {
        if (isHomeViewUnmounted || requestGeneration !== messageWorkerRequestGeneration.value) {
          return
        }
        workerMessageState.value = {
          generation: requestGeneration,
          channelId: input.channelId,
          entries
        }
      })
      .catch(() => {
        if (isHomeViewUnmounted || requestGeneration !== messageWorkerRequestGeneration.value) {
          return
        }
        isWorkerMessagesAvailable.value = false
        workerMessageState.value = null
      })
  },
  { immediate: true }
)

const activeChannelEntries = computed<ChatViewEntry[]>(() => {
  const channelId = activeTextChannel.value?.id
  if (!channelId) {
    return []
  }
  const workerState = workerMessageState.value
  if (
    isWorkerMessagesAvailable.value
    && workerState
    && workerState.generation === messageWorkerRequestGeneration.value
    && workerState.channelId === channelId
  ) {
    return workerState.entries
  }
  return syncMessageEntries.value
})

const countRenderedMessages = (entries: readonly ChatViewEntry[] | undefined): number => {
  if (!entries) return 0
  let count = 0
  for (const entry of entries) {
    if (entry.type === 'message') count += 1
  }
  return count
}

onBeforeUnmount(() => {
  isHomeViewUnmounted = true
  messageWorkerRequestGeneration.value += 1
})

const isNearBottom = (container: HTMLElement, threshold = BOTTOM_SCROLL_THRESHOLD_PX) => {
  const distance = container.scrollHeight - (container.scrollTop + container.clientHeight)
  return distance <= threshold
}

let olderMessagesFetchStartLength = 0

let followsNewest = true

const scrollToBottom = () => {
  followsNewest = true
  if (!messagesContainer.value) return
  messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
}

// The on-screen keyboard shrinks the list, and on phones it is hidden behind the channel list.
watch(messagesContainer, (container, _, onCleanup) => {
  if (!container) return
  const observer = new ResizeObserver(() => {
    if (container.clientHeight && followsNewest) scrollToBottom()
  })
  observer.observe(container)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

const onMessagesScroll = async () => {
  const container = messagesContainer.value
  const channelId = activeTextChannel.value?.id
  if (!container?.clientHeight || !channelId) return
  followsNewest = isNearBottom(container)

  if (container.scrollTop > TOP_SCROLL_THRESHOLD_PX) {
    return
  }

  if (isFetchingOlderMessages.value || chatStore.isLoadingMessagesForChannel(channelId)) {
    return
  }

  if (!chatStore.hasOlderMessagesForChannel(channelId)) {
    return
  }

  previousScrollHeight.value = container.scrollHeight
  olderMessagesFetchStartLength = chatStore.activeChannelMessages.length
  preserveScrollOnNextRender.value = true
  isFetchingOlderMessages.value = true
  const started = chatStore.loadOlderMessages(channelId)
  if (!started) {
    preserveScrollOnNextRender.value = false
    isFetchingOlderMessages.value = false
  }
}

watch(
  () => activeTextChannel.value?.id,
  async () => {
    closeMessageContextMenu()
    preserveScrollOnNextRender.value = false
    isFetchingOlderMessages.value = false
    olderMessagesFetchStartLength = chatStore.activeChannelMessages.length
    messageInput.value = ''
    sendError.value = ''
    pendingMessageAttachments.value = []
    clearReplyDraft()
    await nextTick()
    scrollToBottom()
  }
)

watch(
  () => chatStore.activeChannelMessages.some((message) => message.id === messageContextMenu.value.message?.id),
  (isMessageStillVisible) => {
    if (!isMessageStillVisible) {
      closeMessageContextMenu()
    }
  }
)

watch(
  activeChannelEntries,
  async (newEntries, oldEntries) => {
    if (!activeTextChannel.value) return
    await nextTick()
    const container = messagesContainer.value
    if (!container) return

    if (preserveScrollOnNextRender.value) {
      if (chatStore.activeChannelMessages.length === olderMessagesFetchStartLength) {
        return
      }
      const heightDelta = container.scrollHeight - previousScrollHeight.value
      container.scrollTop += heightDelta
      preserveScrollOnNextRender.value = false
      isFetchingOlderMessages.value = false
      return
    }

    const newLength = countRenderedMessages(newEntries)
    const oldLength = countRenderedMessages(oldEntries)
    if (newLength <= oldLength) {
      return
    }

    if (oldLength === 0 || isNearBottom(container)) {
      scrollToBottom()
    }
  }
)

watch(
  () => (activeTextChannel.value ? chatStore.isLoadingMessagesForChannel(activeTextChannel.value.id) : false),
  (isLoading) => {
    if (!isLoading && isFetchingOlderMessages.value) {
      if (chatStore.activeChannelMessages.length === olderMessagesFetchStartLength) {
        isFetchingOlderMessages.value = false
        preserveScrollOnNextRender.value = false
      }
    }
  }
)

watch(
  () => activeFolderChannel.value?.id,
  (channelId) => {
    folderUploadError.value = null
    if (channelId) {
      chatStore.requestFolderFiles(channelId)
    }
  },
  { immediate: true }
)
</script>

<template>
  <div class="flex-1 flex flex-col h-full bg-zinc-950">
    <template v-if="activeTextChannel">
      <!-- Chat Header -->
      <header class="h-12 phone:h-14 border-b border-white/5 flex items-center px-4 shadow-xs shrink-0 bg-zinc-950/80 backdrop-blur-md relative z-10">
        <PhoneBackButton />
        <h2 class="font-bold text-white flex items-center text-[15px] min-w-0">
          <span class="text-zinc-500 text-lg mr-1.5 font-medium">#</span>
          <span class="truncate">{{ activeTextChannel.name }}</span>
        </h2>
        <button type="button" class="-mr-2 ml-auto grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-400 hover:text-white lg:hidden" title="Members" aria-label="Show members" @click="$emit('open-members')"><Users class="w-5 h-5" /></button>
      </header>

      <!-- Chat Messages Area -->
      <main ref="messagesContainer" class="flex-1 overflow-y-auto p-4 sm:p-5 space-y-1.5 custom-scrollbar bg-radial-[ellipse_at_top] from-zinc-900/40 via-zinc-950 to-zinc-950" @scroll.passive="onMessagesScroll">
          <div v-if="isFetchingOlderMessages" class="text-center text-xs text-zinc-400 py-1 font-medium">Loading older messages...</div>
          <div v-if="chatStore.activeChannelMessages.length === 0" class="flex flex-col justify-end h-full pb-6">
            <div class="w-14 h-14 rounded-2xl bg-zinc-900 border border-white/5 flex items-center justify-center mb-4 shadow-xs">
              <span class="text-2xl text-zinc-400 font-medium">#</span>
            </div>
            <h1 class="text-2xl font-bold text-white mb-1.5 tracking-tight">Welcome to #{{ activeTextChannel.name }}!</h1>
            <p class="text-zinc-400 text-sm">This is the start of the #{{ activeTextChannel.name }} channel.</p>
          </div>

        <template v-for="entry in activeChannelEntries" :key="entry.key">
          <div v-if="entry.type === 'divider'" class="flex items-center gap-3 py-2">
            <hr class="flex-1 border-t border-white/10" />
            <span class="text-[11px] uppercase tracking-wide text-zinc-500 font-bold">{{ entry.label }}</span>
            <hr class="flex-1 border-t border-white/10" />
          </div>

          <div
            v-else
            class="flex items-start gap-3 hover:bg-zinc-900/40 py-1 px-2 -mx-2 rounded-lg transition-colors duration-100 group long-press-menu"
            @contextmenu.stop.prevent="openMessageContextMenu($event, entry.messageId)"
          >
            <AppAvatar
              :src="entry.authorAvatarUrl"
              :fallback="entry.authorUsername"
              wrapper-class="w-10 h-10 rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold mt-0.5 overflow-visible"
              image-class="w-full h-full object-cover rounded-full"
            />
            <div class="flex-1 min-w-0">
              <div class="flex items-baseline gap-2 mb-[1px]">
                <span
                  class="min-w-0 truncate font-semibold text-[14px] cursor-pointer transition-colors hover:brightness-110"
                  :style="{ color: entry.roleColor || '#e4e4e7' }"
                >{{ entry.authorUsername }}</span>
                <span class="shrink-0 text-[10px] font-medium text-zinc-500 group-hover:text-zinc-400">{{ entry.timeLabel }}</span>
              </div>
              <div v-if="entry.reply" class="mb-1 flex max-w-[420px] items-center gap-2 rounded-md border border-white/5 bg-zinc-900/50 px-2.5 py-1.5">
                <Reply class="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                <div class="min-w-0">
                  <p class="text-[11px] font-medium text-zinc-400 truncate">{{ entry.reply.authorName }}</p>
                  <p class="text-[12px] text-zinc-500 truncate">{{ entry.reply.previewText }}</p>
                </div>
              </div>
              <p
                v-if="entry.contentHtml !== null"
                class="text-zinc-300 whitespace-pre-wrap break-words leading-[1.35] text-[14px]"
                v-html="entry.contentHtml"
              ></p>
              <div v-if="entry.attachments.length" class="mt-2 space-y-2">
                <div
                  v-for="attachment in entry.attachments"
                  :key="attachment.id"
                  class="max-w-[420px] space-y-2"
                >
                  <div
                    v-if="attachment.inlineKind === 'video' || attachment.inlineKind === 'audio'"
                    class="media-attachment-embed"
                    :class="{
                      'media-attachment-embed--audio': attachment.inlineKind === 'audio'
                    }"
                  >
                    <div v-if="attachment.inlineKind === 'audio'" class="media-attachment-embed__meta">
                      <p class="media-attachment-embed__title">{{ attachment.displayLabel }}</p>
                      <p class="media-attachment-embed__subtitle">{{ attachment.sizeLabel }}</p>
                    </div>
                    <MessageAttachmentVideoPlayer
                      v-if="attachment.inlineKind === 'video'"
                      :src="attachment.url || ''"
                      :title="attachment.displayLabel"
                    />
                    <audio
                      v-else
                      :src="attachment.url || ''"
                      class="media-attachment-embed__media media-attachment-embed__media--audio"
                      controls
                      preload="metadata"
                    ></audio>
                  </div>
                  <img
                    v-if="attachment.inlineKind === 'image'"
                    :src="attachment.url || ''"
                    :alt="attachment.displayLabel"
                    class="block max-h-[420px] max-w-full rounded-lg border border-white/10 bg-zinc-950/60 object-contain"
                    loading="lazy"
                  />
                  <a
                    v-if="attachment.inlineKind !== 'audio'"
                    :href="attachment.url || '#'"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="flex items-center gap-3 rounded-lg border border-white/10 bg-zinc-900/70 px-3 py-2 text-sm text-zinc-200 transition-colors hover:bg-zinc-800/80"
                    @click="openMessageAttachment(attachment.url, $event)"
                  >
                    <component :is="getFolderFileIconForCategory(attachment.fileCategory)" class="w-4 h-4 shrink-0" :class="attachment.iconClass" />
                    <div class="min-w-0 flex-1">
                      <p class="truncate">{{ attachment.displayLabel }}</p>
                      <p class="text-xs text-zinc-500">{{ attachment.sizeLabel }}</p>
                    </div>
                    <span v-if="attachment.isInline" class="shrink-0 text-[11px] uppercase tracking-wide text-zinc-500">Open</span>
                  </a>
                </div>
              </div>
              <div v-if="entry.embeds.length > 0" class="mt-2 space-y-2">
                <div
                  v-for="(embed, embedIndex) in entry.embeds"
                  :key="`${entry.messageId}-embed-${embedIndex}`"
                  :class="embed.containerClass"
                >
                  <button
                    v-if="useTwitchWindow && embed.type === 'twitch' && embed.iframeSrc"
                    type="button"
                    class="block w-full p-3 text-left hover:bg-[#30343b]"
                    @click="playTwitch(embed.iframeSrc)"
                  >
                    <span class="block truncate text-sm font-medium text-white">{{ embed.title }}</span>
                    <span class="text-xs text-violet-300">Play in Twitch window</span>
                  </button>
                  <iframe
                    v-else-if="embed.iframeSrc"
                    :src="embed.iframeSrc || ''"
                    :class="embed.iframeClass"
                    loading="lazy"
                    referrerpolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowfullscreen
                    sandbox="allow-same-origin allow-scripts allow-popups allow-presentation allow-popups-to-escape-sandbox"
                  />

                  <a
                    v-else-if="embed.type === 'x'"
                    :href="embed.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="block p-4 hover:bg-[#17181c] transition-colors"
                  >
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0 flex-1">
                        <p class="text-xs uppercase tracking-wide text-sky-400">{{ embed.provider }}</p>
                        <p class="mt-1 text-sm font-semibold text-white truncate">{{ embed.xAuthorHeading }}</p>
                        <p v-if="embed.xMeta" class="mt-1 text-xs text-zinc-400 break-all">
                          @{{ embed.xMeta?.username }} · Post {{ embed.xMeta?.postId }}
                        </p>
                        <p v-if="embed.description" class="mt-3 text-sm leading-6 text-zinc-200 whitespace-pre-wrap break-words">{{ embed.description }}</p>
                        <img
                          v-if="embed.xMediaSrc && embed.mediaType === 'image'"
                          :src="embed.xMediaSrc || ''"
                          alt="X post media"
                          class="mt-3 max-h-[420px] w-full rounded-xl object-cover"
                          loading="lazy"
                        />
                        <div
                          v-else-if="embed.xMediaSrc && embed.mediaType === 'video'"
                          class="mt-3 overflow-hidden rounded-xl border border-[#3f4147] bg-black"
                        >
                          <img
                            :src="embed.xMediaSrc || ''"
                            alt="X post video preview"
                            class="max-h-[420px] w-full object-cover"
                            loading="lazy"
                          />
                          <div class="flex items-center justify-between gap-3 border-t border-[#3f4147] px-3 py-2 text-xs text-zinc-300">
                            <span>Video preview</span>
                            <span class="rounded-full border border-[#4a4d55] px-2 py-1 uppercase tracking-wide">Open on X</span>
                          </div>
                        </div>
                        <p class="mt-2 text-xs text-blue-300 truncate">{{ embed.displayUrl }}</p>
                      </div>
                      <div class="shrink-0 rounded-full border border-[#3f4147] px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-zinc-300">
                        Open
                      </div>
                    </div>
                  </a>

                  <a
                    v-if="embed.showFallbackLink"
                    :href="embed.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="flex items-stretch gap-3 p-3 hover:bg-[#30343b] transition-colors"
                  >
                    <img
                      v-if="embed.thumbnailUrl"
                      :src="embed.thumbnailUrl"
                      :alt="embed.title"
                      class="w-20 h-20 object-cover rounded-md shrink-0"
                      loading="lazy"
                    />
                    <div class="min-w-0 flex-1">
                      <p class="text-xs uppercase tracking-wide text-gray-400">{{ embed.provider }}</p>
                      <p class="text-sm font-medium text-white truncate">{{ embed.title }}</p>
                      <p v-if="embed.description" class="text-xs text-gray-300 line-clamp-2 mt-1">{{ embed.description }}</p>
                      <p class="text-xs text-blue-300 truncate mt-1">{{ embed.displayUrl }}</p>
                    </div>
                  </a>
                </div>
              </div>
              <div v-if="entry.reactions.length > 0" class="mt-2 flex flex-wrap gap-2">
                <MessageReactionChip
                  v-for="reaction in entry.reactions"
                  :key="`${entry.messageId}-${reaction.emoji}`"
                  :reaction="reaction"
                  @toggle="toggleMessageReactionForEntry(entry, $event)"
                />
              </div>
            </div>
          </div>
        </template>
      </main>

      <div
        v-if="messageContextMenu.visible"
        ref="messageContextMenuRef"
        class="fixed z-50 w-56 rounded-xl border border-white/10 bg-zinc-950 shadow-2xl py-1 backdrop-blur-md"
        :style="{ left: `${messageContextMenu.x}px`, top: `${messageContextMenu.y}px` }"
        role="menu"
        @click.stop
        @contextmenu.stop
        >
          <div
            v-if="messageContextMenu.message && canReactToMessage(messageContextMenu.message)"
            class="px-3 py-2 border-b border-white/5"
          >
            <p class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Add reaction</p>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="emoji in MESSAGE_REACTION_OPTIONS"
                :key="emoji"
                type="button"
                class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-zinc-900/70 text-base text-zinc-200 transition-colors hover:bg-zinc-800/80"
                role="menuitem"
                @click="toggleReactionFromContextMenu(emoji)"
              >
                <span v-twemoji="emoji" class="inline-flex items-center justify-center"></span>
              </button>
            </div>
          </div>
          <button
            v-if="messageContextMenu.message && canReplyToMessage(messageContextMenu.message)"
            type="button"
          class="w-full px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors"
          role="menuitem"
          @click="startReplyFromContextMenu"
        >
          <Reply class="w-4 h-4" />
          Reply
        </button>
        <button
          v-if="messageContextMenu.message && canCopyMessage(messageContextMenu.message)"
          type="button"
          class="w-full px-3 py-2 text-left text-sm text-zinc-200 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors"
          role="menuitem"
          @click="copyMessageFromContextMenu"
        >
          <Copy class="w-4 h-4" />
          Copy text
        </button>
        <button
          v-if="messageContextMenu.message && canDeleteMessage(messageContextMenu.message)"
          type="button"
          class="w-full px-3 py-2 text-left text-sm text-red-400 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors"
          role="menuitem"
          @click="deleteMessageFromContextMenu"
        >
          <Trash2 class="w-4 h-4" />
          Delete message
        </button>
      </div>

      <!-- Chat Input Area -->
      <div class="p-4 pt-1 phone:p-3 phone:pt-1 shrink-0 bg-zinc-950 relative z-10">
        <input
          ref="messageAttachmentInput"
          type="file"
          multiple
          class="hidden"
          @change="onMessageAttachmentPicked"
        />
        <div v-if="replyDraftMessage" class="mb-2 flex items-start justify-between gap-3 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-2.5">
          <div class="min-w-0">
            <p class="text-xs font-semibold text-indigo-300">Replying to {{ getReplyAuthorName(replyDraftMessage) }}</p>
            <p class="text-xs text-zinc-400 truncate">{{ getReplyPreviewText(replyDraftMessage) }}</p>
          </div>
          <button
            type="button"
            class="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white transition-colors"
            @click="clearReplyDraft"
          >
            <X class="w-4 h-4" />
          </button>
        </div>
        <div v-if="pendingMessageAttachments.length > 0" class="mb-2 space-y-2 rounded-lg border border-white/5 bg-zinc-900/40 p-2.5">
          <div
            v-for="(attachment, attachmentIndex) in pendingMessageAttachments"
            :key="`${attachment.name}-${attachment.size}-${attachmentIndex}`"
            class="flex items-center gap-3 rounded-md bg-zinc-900/70 px-3 py-2"
          >
            <component :is="getFolderFileIcon(attachment.name)" class="w-4 h-4 shrink-0" :class="getFolderFileIconClass(attachment.name)" />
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
        <div class="phone:relative bg-zinc-900/60 border border-white/5 rounded-lg py-2.5 px-3 phone:p-1.5 flex items-center gap-2.5 phone:gap-1.5 shadow-xs focus-within:ring-1 focus-within:ring-indigo-500/50 focus-within:border-indigo-500/30 transition-all duration-200 focus-within:bg-zinc-900/90" :class="isReadOnlyRssChannel ? 'opacity-80' : ''">
          <button type="button" aria-label="Attach files" class="w-6 h-6 phone:w-9 phone:h-9 rounded-full bg-zinc-800 flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-700 shrink-0 transition-colors disabled:opacity-50" :disabled="isReadOnlyRssChannel || isSendingMessage" @click="onOpenMessageAttachmentPicker">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path></svg>
          </button>
          <div class="message-input-shell">
            <input 
              ref="messageInputElement"
              v-model="messageInput"
              @paste="onMessageInputPaste"
              @keyup.enter="sendMessage"
              type="text"
              enterkeyhint="send"
              :placeholder="messagePlaceholder"
              :disabled="isReadOnlyRssChannel || isSendingMessage"
              class="message-input-native bg-transparent border-none outline-hidden flex-1 text-[14px]"
            />
          </div>
          <div ref="messageEmojiPickerRef" class="relative phone:static shrink-0">
            <button
              type="button"
              class="w-8 h-8 phone:w-9 phone:h-9 rounded-full bg-zinc-800/80 flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-700 transition-colors disabled:opacity-50"
              :disabled="isReadOnlyRssChannel || isSendingMessage"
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
              @action="closeMessageEmojiPicker"
              @select="handleMessageEmojiSelection"
            />
          </div>
          <button
            v-if="isPhone"
            type="button"
            class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-indigo-600 text-white hover:bg-indigo-500 disabled:bg-transparent disabled:text-zinc-500"
            aria-label="Send message"
            :disabled="isReadOnlyRssChannel || isSendingMessage || (!messageInput.trim() && !pendingMessageAttachments.length)"
            @pointerdown.prevent
            @click="sendMessage"
          >
            <Send class="w-4 h-4" />
          </button>
        </div>
        <p v-if="sendError" class="mt-2 text-xs text-red-400" role="alert">{{ sendError }}</p>
        <p v-if="isReadOnlyRssChannel" class="mt-2 text-xs text-gray-400">
          RSS feed channels are read-only without the send RSS messages permission.
        </p>
      </div>
    </template>

    <template v-else-if="activeFolderChannel">
      <header class="h-14 border-b border-white/5 flex items-center justify-between gap-2 px-6 phone:px-4 shadow-xs shrink-0 bg-zinc-950/80 backdrop-blur-md relative z-10">
        <PhoneBackButton />
        <h2 class="font-bold text-white flex items-center text-[15px] min-w-0 phone:mr-auto">
          <span v-twemoji="'📁'" class="text-zinc-500 text-lg mr-1.5 font-medium inline-flex items-center"></span>
          <span class="truncate">{{ activeFolderChannel.name }}</span>
        </h2>
        <div class="flex items-center gap-2 shrink-0">
          <div class="flex items-center rounded-lg border border-white/5 bg-zinc-900/50 p-0.5">
            <button
              type="button"
              class="px-2.5 py-1 phone:py-2 text-xs rounded-md text-zinc-400 transition-colors font-medium"
              :class="folderViewMode === 'list' ? 'bg-zinc-800 text-white shadow-xs' : 'hover:bg-zinc-800/50 hover:text-zinc-300'"
              @click="folderViewMode = 'list'"
            >
              List
            </button>
            <button
              type="button"
              class="px-2.5 py-1 phone:py-2 text-xs rounded-md text-zinc-400 transition-colors font-medium"
              :class="folderViewMode === 'tiles' ? 'bg-zinc-800 text-white shadow-xs' : 'hover:bg-zinc-800/50 hover:text-zinc-300'"
              @click="folderViewMode = 'tiles'"
            >
              Tiles
            </button>
          </div>

          <template v-if="canUploadToFolder">
            <input
              ref="folderFileInput"
              type="file"
              class="hidden"
              @change="onFolderFilePicked"
            />
            <button
              type="button"
              class="px-3 py-1.5 phone:py-2.5 text-sm rounded-sm bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-60"
              :disabled="isUploadingFolderFile"
              :aria-label="isUploadingFolderFile ? 'Uploading...' : 'Upload File'"
              @click="openFolderUploadPicker"
            >
              <Upload class="hidden w-4 h-4 phone:block" :class="isUploadingFolderFile ? 'animate-pulse' : ''" />
              <span class="phone:hidden">{{ isUploadingFolderFile ? 'Uploading...' : 'Upload File' }}</span>
            </button>
          </template>
          <button type="button" class="-mr-2 grid h-11 w-9 shrink-0 place-items-center rounded-xl text-zinc-400 hover:text-white lg:hidden" title="Members" aria-label="Show members" @click="$emit('open-members')"><Users class="w-5 h-5" /></button>
        </div>
      </header>

      <main class="flex-1 overflow-y-auto p-4 custom-scrollbar">
        <p v-if="folderUploadError" class="mb-3 text-sm text-red-400">{{ folderUploadError }}</p>
        <p v-if="chatStore.lastError && chatStore.activeMainPanel.type === 'folder'" class="mb-3 text-sm text-red-400">{{ chatStore.lastError }}</p>

        <div v-if="activeFolderFiles.length === 0" class="h-full flex flex-col items-center justify-center text-zinc-500">
          <Folder class="w-16 h-16 mb-4 opacity-20" />
          <p class="text-sm font-medium">No files in this folder yet.</p>
        </div>

        <div v-else-if="folderViewMode === 'list'" class="space-y-2">
          <div
            v-for="file in activeFolderFiles"
            :key="file.id"
            class="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-3 rounded-xl border border-white/5 bg-zinc-900/60 px-4 py-3 hover:bg-zinc-900/80 transition-colors"
          >
            <div class="min-w-0 flex items-center gap-4">
              <div class="w-10 h-10 rounded-lg bg-zinc-800 border border-white/5 flex items-center justify-center shrink-0 shadow-xs group-hover:bg-zinc-700 transition-colors">
                <component
                  :is="getFolderFileIcon(file.original_name)"
                  class="w-5 h-5"
                  :class="getFolderFileIconClass(file.original_name)"
                />
              </div>
              <div class="min-w-0">
                <p class="truncate text-[13px] text-zinc-200 font-bold group-hover:text-white transition-colors">{{ file.original_name }}</p>
                <div class="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium text-zinc-500 mt-0.5">
                  <span class="bg-zinc-800 px-1.5 py-0.5 border border-white/5 rounded-sm text-zinc-400">{{ formatFileSize(file.size_bytes) }}</span>
                  <span>•</span>
                  <span>{{ file.uploader_username || 'Unknown uploader' }}</span>
                  <span>•</span>
                  <span>{{ formatTime(file.created_at) }}</span>
                </div>
              </div>
            </div>
            <div class="shrink-0 flex items-center gap-2">
              <button
                type="button"
                class="max-sm:flex-1 px-3 py-1.5 phone:py-2.5 text-[13px] font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-colors"
                @click="requestFolderFileDownload(file.id)"
              >
                Download
              </button>
              <button
                v-if="canManageFolderFiles"
                type="button"
                class="max-sm:flex-1 px-3 py-1.5 phone:py-2.5 text-[13px] font-medium rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 transition-colors"
                @click="requestFolderFileDelete(file.id, file.original_name)"
              >
                Delete
              </button>
            </div>
          </div>
        </div>

        <div v-else class="grid gap-4 phone:gap-3 grid-cols-[repeat(auto-fill,minmax(180px,1fr))] phone:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] p-2 phone:p-0">
          <div
            v-for="file in activeFolderFiles"
            :key="file.id"
            class="group relative rounded-xl border border-white/5 bg-zinc-900/60 p-4 flex flex-col items-center justify-center hover:bg-zinc-800/80 hover:border-white/10 transition-all duration-300 shadow-xs overflow-hidden min-h-[160px]"
          >
            <div class="w-full flex flex-col items-center justify-center text-center gap-3 transition-transform duration-300 group-hover:-translate-y-2">
              <div class="flex justify-center items-center w-16 h-16 rounded-2xl bg-zinc-800 border border-white/5 shadow-xs text-zinc-400 group-hover:scale-110 group-hover:bg-zinc-700 transition-all duration-300">
                <component
                  :is="getFolderFileIcon(file.original_name)"
                  class="w-8 h-8 shrink-0"
                  :class="getFolderFileIconClass(file.original_name)"
                />
              </div>
              <div class="w-full">
                <p class="w-full truncate text-[13px] text-zinc-200 font-bold px-1 group-hover:text-white transition-colors" :title="file.original_name">{{ file.original_name }}</p>
                <p class="w-full text-[11px] font-medium text-zinc-500 mt-1 truncate px-1" :title="`${file.uploader_username || 'Unknown uploader'} • ${formatTime(file.created_at)}`">
                  {{ formatFileSize(file.size_bytes) }}
                </p>
              </div>
            </div>
            
            <div class="absolute inset-x-0 bottom-0 p-3 pt-6 w-full flex gap-1.5 opacity-0 group-hover:opacity-100 transition-all duration-300 bg-linear-to-t from-zinc-950 via-zinc-900/90 to-transparent translate-y-2 group-hover:translate-y-0 touch:static touch:mt-3 touch:p-0 touch:translate-y-0 touch:bg-none touch:opacity-100" :class="canManageFolderFiles ? 'grid grid-cols-2 phone:grid-cols-1' : 'flex justify-center'">
              <button
                type="button"
                class="w-full flex justify-center items-center py-1.5 touch:py-2.5 text-xs font-bold rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white transition-colors shadow-xs"
                @click="requestFolderFileDownload(file.id)"
                title="Download"
              >
                Download
              </button>
              <button
                v-if="canManageFolderFiles"
                type="button"
                class="w-full flex justify-center items-center py-1.5 touch:py-2.5 text-xs font-bold rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 hover:text-red-300 transition-colors shadow-xs"
                @click="requestFolderFileDelete(file.id, file.original_name)"
                title="Delete"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      </main>
    </template>

    <DriveTogetherPanel
      v-else-if="activeVoiceChannel?.type === 'drive'"
      :key="activeVoiceChannel.id"
      :channel-id="activeVoiceChannel.id"
      :channel-name="activeVoiceChannel.name"
      @back="closeContent"
    />
    <VoiceChannelPanel
      v-else-if="activeVoiceChannel"
      :key="activeVoiceChannel.id"
      :channel-id="activeVoiceChannel.id"
      :channel-name="activeVoiceChannel.name"
    />

    <template v-else>
      <header v-if="isPhone" class="flex h-14 shrink-0 items-center border-b border-white/5 px-4"><PhoneBackButton /></header>
      <div class="flex-1 flex items-center justify-center flex-col px-4 text-zinc-500 bg-radial-[ellipse_at_center] from-zinc-900/30 via-zinc-950 to-zinc-950">
        <div class="w-32 h-32 mb-8 flex items-center justify-center opacity-40 mix-blend-plus-lighter">
          <RougeCordMark :size="128" />
        </div>
        <h2 class="text-2xl font-bold text-white mb-3 tracking-tight">No Channel Selected</h2>
        <p class="text-[15px] max-w-md text-center">Select a channel from the sidebar to start chatting in RougeCord.</p>
      </div>
    </template>
  </div>
</template>
