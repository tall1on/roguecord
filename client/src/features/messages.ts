import { Copy, Reply, Trash2 } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { useComposerStore } from '../stores/composer'
import { useMessageTextStore } from '../stores/messageText'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { canDeleteMessage, canReactInChannel, getPostingProblem } from '../utils/messageRights'

const QuickReactions = defineAsyncComponent(() => import('../components/chat/QuickReactions.vue'))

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
      const text = messageText.toPlain(message.content ?? '')
      if (text) items.push({ id: 'copy', label: 'Copy text', icon: Copy, run: () => copyText(text) })
      return items
    }
  })

  addMenuSection('message', {
    id: 'delete',
    order: 900,
    items: ({ message }) => exists(message.id) && canDeleteMessage(message)
      ? [{ id: 'delete', label: 'Delete message', icon: Trash2, danger: true, run: () => chat.deleteMessage(message.channel_id, message.id) }]
      : []
  })
}
