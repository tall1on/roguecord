import { Copy, Eraser, ListChecks, Paperclip, Pencil, Pin, PinOff, Reply, Trash2 } from 'lucide-vue-next'
import { defineAsyncComponent, watch } from 'vue'
import { PHONE_LAYOUT_QUERY } from '../composables/usePhoneLayout'
import { useChatStore, type Message } from '../stores/chat'
import { useComposerStore } from '../stores/composer'
import { onServerEvent, onServerReset } from '../stores/serverEvents'
import { useTypingStore } from '../stores/typing'
import { openDialog } from '../ui/dialogs'
import { useMessageTextStore } from '../stores/messageText'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { keepReadingPosition, resetMessageNavigation, returnToNewest, showNavigationNotice } from '../ui/messageNavigation'
import { editedMessageId, messagePanel, resetMessageTools, startMessageSelection, stopMessageSelection } from '../ui/messageTools'
import { hasMessages } from '../utils/channelRules'
import { canAttachFiles, canDeleteMessage, canEditMessage, canManageMessages, canReactInChannel, getPostingProblem } from '../utils/messageRights'

const QuickReactions = defineAsyncComponent(() => import('../components/chat/QuickReactions.vue'))
const CleanupMessagesDialog = defineAsyncComponent(() => import('../components/dialogs/CleanupMessagesDialog.vue'))

const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
  } catch (error) {
    console.warn('Could not copy the message:', error)
  }
}

export const startMessages = () => {
  const chat = useChatStore()
  const composer = useComposerStore()
  useTypingStore()

  watch(() => chat.ws, chat.forgetMessageRequests, { flush: 'sync' })
  onServerEvent('channels_list', keepReadingPosition)
  // Whoever writes wants to see it, also while reading old messages.
  onServerEvent('new_message', ({ message }) => {
    if (message?.user_id === chat.currentUser?.id && message?.channel_id === chat.activeMainPanel.channelId) returnToNewest(message.channel_id)
  })
  onServerReset(() => {
    resetMessageNavigation()
    resetMessageTools()
  })
  watch(() => chat.activeMainPanel.channelId, () => {
    stopMessageSelection()
    // There it covers the messages.
    if (window.matchMedia(PHONE_LAYOUT_QUERY).matches) messagePanel.value = null
  })

  const setPinned = async (message: Message, pinned: boolean) => {
    const { id, channel_id } = message
    try {
      await chat.request('set_message_pinned', { channel_id, message_id: id, pinned }, ({ type, payload }) =>
        type === 'message_pin_success' && payload.message_id === id ? true : null)
    } catch (error) {
      showNavigationNotice(error instanceof Error ? error.message : 'Could not change the pin')
    }
  }
  const messageText = useMessageTextStore()
  // The menu stays open while messages come and go, but not for one that was deleted.
  const exists = (id: string) => chat.activeChannelMessages.some((message) => message.id === id)

  addMenuSection('message', {
    id: 'reactions',
    title: 'Add reaction',
    order: 100,
    items: ({ message }) => exists(message.id) && canReactInChannel(message.channel_id)
      ? [{ id: 'quick', label: 'Add reaction', component: QuickReactions }]
      : []
  })

  addMenuSection('message', {
    id: 'actions',
    order: 500,
    items: ({ message }) => {
      if (!exists(message.id)) return []
      const channel = chat.channels.find((entry) => entry.id === message.channel_id)
      const items: MenuItem[] = []
      if (channel && !getPostingProblem(channel)) {
        items.push({ id: 'reply', label: 'Reply', icon: Reply, run: () => { composer.getDraft(message.channel_id).replyTo = message } })
      }
      // The menu stays open while the message changes.
      const latest = chat.activeChannelMessages.find((entry) => entry.id === message.id) ?? message
      if (canEditMessage(latest)) items.push({ id: 'edit', label: 'Edit message', icon: Pencil, run: () => { editedMessageId.value = message.id } })
      const text = messageText.toPlain(latest.content ?? '')
      if (text) items.push({ id: 'copy', label: 'Copy text', icon: Copy, run: () => copyText(text) })
      if (canManageMessages(message.channel_id)) {
        items.push(latest.pinned_at
          ? { id: 'unpin', label: 'Unpin message', icon: PinOff, run: () => setPinned(message, false) }
          : { id: 'pin', label: 'Pin message', icon: Pin, run: () => setPinned(message, true) })
      }
      return items
    }
  })

  addMenuSection('message', {
    id: 'delete',
    order: 900,
    items: ({ message }) => [
      ...(exists(message.id) && canManageMessages(message.channel_id)
        ? [{ id: 'select', label: 'Select messages', icon: ListChecks, run: () => startMessageSelection(message) }]
        : []),
      ...(exists(message.id) && canDeleteMessage(message)
        ? [{ id: 'delete', label: 'Delete message', icon: Trash2, danger: true, run: () => chat.deleteMessage(message.channel_id, message.id) }]
        : [])
    ]
  })

  addMenuSection('composer', {
    id: 'files',
    order: 100,
    items: ({ channel }) => [{
      id: 'files', label: 'Attach files', icon: Paperclip, disabled: !canAttachFiles(channel), run: () => { composer.fileRequest = channel.id }
    }]
  })

  addMenuSection('channel', {
    id: 'cleanup',
    order: 800,
    items: ({ channel }) => hasMessages(channel.type) && canManageMessages(channel.id)
      ? [{ id: 'cleanup', label: 'Clean up messages', icon: Eraser, run: () => openDialog(CleanupMessagesDialog, { channel }) }]
      : []
  })
}
