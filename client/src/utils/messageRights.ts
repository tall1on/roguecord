import { useChatStore, type Channel, type Message } from '../stores/chat'
import { formatMoment } from './dateText'

type PostChannel = Pick<Channel, 'id' | 'type'>

/** Why the signed-in member cannot write in a channel, or null if they can. The server checks the same again. */
export const getPostingProblem = (channel: PostChannel): string | null => {
  const chat = useChatStore()
  if (chat.ownTimeout) return `You are timed out until ${formatMoment(chat.ownTimeout.until)}`
  if (chat.mustAcceptRules) return 'Accept the rules of this server to write here'
  if (channel.type === 'rss') return chat.canInChannel(channel.id, 'send_rss_messages') ? null : 'This RSS channel is read-only for your role'
  return chat.canInChannel(channel.id, 'send_messages') ? null : 'You cannot write in this channel'
}

export const canAttachFiles = (channel: PostChannel) => !getPostingProblem(channel) && useChatStore().canInChannel(channel.id, 'attach_files')

export const canReactInChannel = (channelId: string) => useChatStore().canInChannel(channelId, 'add_reactions')

/** Only authors edit, and only where they may still write. */
export const canEditMessage = (message: Message) => {
  const chat = useChatStore()
  const channel = chat.channels.find((entry) => entry.id === message.channel_id)
  return chat.hasMessageTools && message.user_id === chat.currentUser?.id && !message.sticker && !message.poll && !!channel && !getPostingProblem(channel)
}

/** Pinning, and deleting several messages at once. */
export const canManageMessages = (channelId: string) => {
  const chat = useChatStore()
  return chat.hasMessageTools && chat.canInChannel(channelId, 'manage_messages')
}

export const canDeleteMessage = (message: Message) => {
  const chat = useChatStore()
  if (message.user_id === chat.currentUser?.id) return true
  if (!chat.canInChannel(message.channel_id, 'manage_messages')) return false
  // Members can only be moderated by somebody with a higher role. Whoever left has none.
  const author = chat.users.find((user) => user.id === message.user_id)
  return !author || chat.getUserHighestRolePosition(author) < chat.getUserHighestRolePosition(chat.currentUser)
}
