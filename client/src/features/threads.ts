import { Archive, ArchiveRestore, Bell, BellOff, Lock, LockOpen, MessageSquarePlus, MessageSquareText, Pencil, Pin, PinOff, Trash2 } from 'lucide-vue-next'
import { watch } from 'vue'
import ThreadActions from '../components/threads/ThreadActions.vue'
import ThreadBlock from '../components/threads/ThreadBlock.vue'
import ThreadsButton from '../components/threads/ThreadsButton.vue'
import { useChatStore } from '../stores/chat'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { addHeaderAction, addMessageBlock } from '../ui/messageBlocks'
import { messagePanel } from '../ui/messageTools'
import { changeThread, deleteThread, openEditThread, openNewThread, openThread, setFollowing } from '../ui/threads'
import { canArchiveThread, canCreateThread, canEditThread, canModerateThread } from '../utils/threadRights'

export const startThreads = () => {
  const chat = useChatStore()
  const parentOf = (threadId: string) => chat.channels.find(({ id }) => id === chat.threads.get(threadId)?.parent_id)
  const isPost = (threadId: string) => parentOf(threadId)?.type === 'forum'

  addMessageBlock({ id: 'thread', order: 900, shows: (message) => !!message.thread, component: ThreadBlock })
  addHeaderAction({ id: 'thread', order: 90, shows: ({ type }) => type === 'thread', component: ThreadActions })
  const hasPanel = (channelId: string | null) => {
    const channel = chat.channels.find(({ id }) => id === channelId)
    return chat.hasThreadSupport && (channel?.type === 'text' || (channel?.type === 'thread' && !isPost(channel.id)))
  }
  addHeaderAction({ id: 'threads', order: 100, shows: ({ id }) => hasPanel(id), component: ThreadsButton })
  watch(() => messagePanel.value === 'threads' && !hasPanel(chat.activeMainPanel.channelId), (useless) => { if (useless) messagePanel.value = null })

  addMenuSection('message', {
    id: 'thread',
    order: 510,
    items: ({ message }) => {
      const channel = chat.channels.find(({ id }) => id === message.channel_id)
      // The menu stays open while the message changes.
      const latest = chat.activeChannelMessages.find(({ id }) => id === message.id)
      if (!latest || channel?.type !== 'text') return []
      if (latest.thread) return [{ id: 'open', label: 'Open thread', icon: MessageSquareText, run: () => openThread(latest.thread!) }]
      return canCreateThread(channel) && chat.canInChannel(channel.id, 'read_message_history')
        ? [{ id: 'create', label: 'Create thread', icon: MessageSquarePlus, run: () => openNewThread(channel, latest) }]
        : []
    }
  })

  addMenuSection('channel', {
    id: 'new-thread',
    order: 300,
    items: ({ channel }) => canCreateThread(channel)
      ? [{ id: 'new', label: channel.type === 'forum' ? 'New post' : 'New thread', icon: MessageSquarePlus, run: () => openNewThread(channel) }]
      : []
  })

  // The menu of a thread is that of a channel, without everything that only channels have.
  addMenuSection('channel', {
    id: 'follow',
    order: 110,
    items: ({ channel }): MenuItem[] => {
      const thread = chat.threads.get(channel.id)
      if (!thread) return []
      return [chat.followedThreadIds.has(thread.id)
        ? { id: 'leave', label: `Leave ${isPost(thread.id) ? 'post' : 'thread'}`, icon: BellOff, run: () => setFollowing(thread, false) }
        : { id: 'follow', label: `Follow ${isPost(thread.id) ? 'post' : 'thread'}`, icon: Bell, run: () => setFollowing(thread, true) }]
    }
  })
  addMenuSection('channel', {
    id: 'thread',
    order: 450,
    items: ({ channel }): MenuItem[] => {
      const thread = chat.threads.get(channel.id)
      if (!thread) return []
      const noun = isPost(thread.id) ? 'post' : 'thread'
      return [
        ...(canEditThread(thread) ? [{ id: 'edit', label: `Edit ${noun}`, icon: Pencil, run: () => openEditThread(thread) }] : []),
        ...(canArchiveThread(thread) ? [thread.archived
          ? { id: 'open', label: `Open ${noun} again`, icon: ArchiveRestore, run: () => changeThread(thread, { archived: false }) }
          : { id: 'archive', label: `Archive ${noun}`, icon: Archive, run: () => changeThread(thread, { archived: true }) }] : []),
        ...(canModerateThread(thread) ? [
          thread.locked
            ? { id: 'unlock', label: `Unlock ${noun}`, icon: LockOpen, run: () => changeThread(thread, { locked: false }) }
            : { id: 'lock', label: `Lock ${noun}`, icon: Lock, run: () => changeThread(thread, { locked: true }) },
          ...(noun === 'post' ? [thread.pinned
            ? { id: 'unpin', label: 'Unpin post', icon: PinOff, run: () => changeThread(thread, { pinned: false }) }
            : { id: 'pin', label: 'Pin post', icon: Pin, run: () => changeThread(thread, { pinned: true }) }] : [])
        ] : [])
      ]
    }
  })
  addMenuSection('channel', {
    id: 'delete-thread',
    order: 900,
    items: ({ channel }) => {
      const thread = chat.threads.get(channel.id)
      if (!thread || !canModerateThread(thread)) return []
      const post = isPost(thread.id)
      return [{ id: 'delete', label: `Delete ${post ? 'post' : 'thread'}`, icon: Trash2, danger: true, run: () => deleteThread(thread, post) }]
    }
  })
}
