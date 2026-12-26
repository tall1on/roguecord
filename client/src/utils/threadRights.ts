import { useChatStore, type Channel, type Thread } from '../stores/chat'
import { hasThreads } from './channelRules'
import { canModerateAuthor } from './messageRights'

// What the app offers. The server checks the same again.

export const canCreateThread = (channel: Pick<Channel, 'id' | 'type'>): boolean => {
  const chat = useChatStore()
  return chat.hasThreadSupport && hasThreads(channel.type) && chat.canInChannel(channel.id, 'create_threads')
    // A post begins with a message.
    && (channel.type !== 'forum' || chat.canInChannel(channel.id, 'send_messages_in_threads'))
}

/** Locking, pinning and deleting. */
export const canModerateThread = (thread: Thread): boolean =>
  useChatStore().canInChannel(thread.id, 'manage_threads') && canModerateAuthor(thread.creator_id)

/** The name, the tags and when it is archived. */
export const canEditThread = (thread: Thread): boolean => {
  const chat = useChatStore()
  return canModerateThread(thread) || (thread.creator_id === chat.currentUser?.id && chat.canInChannel(thread.id, 'send_messages'))
}

export const canArchiveThread = (thread: Thread): boolean =>
  canEditThread(thread) || (thread.archived && useChatStore().canInChannel(thread.id, 'send_messages'))
