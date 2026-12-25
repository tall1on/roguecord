import { AtSign } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { useComposerStore } from '../stores/composer'
import { useMessageTextStore } from '../stores/messageText'
import { useUnreadMentionsStore } from '../stores/unreadMentions'
import { addMenuSection } from '../ui/menus'
import { mentionToken } from '../utils/mentions'

export const startMentions = () => {
  const composer = useComposerStore()
  const messageText = useMessageTextStore()
  const chat = useChatStore()
  // It counts from the first message on.
  useUnreadMentionsStore()

  addMenuSection('member', {
    id: 'mention',
    order: 100,
    items: ({ user }) => {
      const label = messageText.directory.labels.get(mentionToken('user', user.id))
      const write = composer.writeAtCursor
      const { channelId } = chat.activeMainPanel
      return label && write && channelId ? [{ id: 'mention', label: 'Mention', icon: AtSign, run: () => write(channelId, `${label} `) }] : []
    }
  })
}
