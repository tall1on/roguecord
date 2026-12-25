import type { Message } from '../stores/chat'
import { jumpToMessage } from '../ui/messageNavigation'
import { messagePanel } from '../ui/messageTools'
import { usePhoneLayout } from './usePhoneLayout'

/** Goes to a message from a panel, which covers the messages on phones. */
export const useOpenFromPanel = () => {
  const isPhone = usePhoneLayout()
  return (message: Message | undefined) => {
    if (!message) return
    if (isPhone.value) messagePanel.value = null
    void jumpToMessage(message.channel_id, message.id)
  }
}
