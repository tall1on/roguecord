import { defineAsyncComponent } from 'vue'
import { useChatStore, type Channel, type Message, type Thread } from '../stores/chat'
import { openDialog } from './dialogs'
import { openMenu } from './menus'
import { showNavigationNotice } from './messageNavigation'
import { goToChannel } from './navigation'

const ThreadDialog = defineAsyncComponent(() => import('../components/threads/ThreadDialog.vue'))

/** Starts a thread, from a message if there is one, or a post in a forum. */
export const openNewThread = (channel: Channel, message?: Message) => openDialog(ThreadDialog, { channel, message })
export const openEditThread = (thread: Thread) => {
  const channel = useChatStore().channels.find(({ id }) => id === thread.parent_id)
  if (channel) openDialog(ThreadDialog, { channel, thread })
}

export const openThread = (thread: Thread) => {
  useChatStore().rememberThreads([thread])
  goToChannel(thread.id)
}

/** The same menu as in the list of channels. */
export const openThreadMenu = (event: MouseEvent, thread: Thread) => {
  const chat = useChatStore()
  chat.rememberThreads([thread])
  const channel = chat.channels.find(({ id }) => id === thread.id)
  if (channel) openMenu(event, 'channel', { channel })
}

let requests = 0
/** Asks the server for something about threads. Rejects with its reason. */
export const requestThread = <T = true>(type: string, payload: object, answer: string, read: (payload: any) => T = () => true as T): Promise<T> => {
  const request_id = `thread-action:${++requests}`
  return useChatStore().request(type, { ...payload, request_id }, (message) =>
    message.type === answer && message.payload.request_id === request_id ? read(message.payload) : null)
}

const showFailure = (error: unknown) => showNavigationNotice(error instanceof Error ? error.message : 'This did not work')

export type ThreadChanges = Partial<Pick<Thread, 'name' | 'archived' | 'locked' | 'pinned' | 'auto_archive_minutes' | 'tag_ids'>>
export const saveThread = (threadId: string, changes: ThreadChanges) => requestThread('update_thread', { thread_id: threadId, ...changes }, 'thread_update_success')

export const changeThread = (thread: Thread, changes: ThreadChanges) => saveThread(thread.id, changes).catch(showFailure)
export const setFollowing = (thread: Thread, following: boolean) =>
  requestThread('follow_thread', { thread_id: thread.id, following }, 'thread_follow_success').catch(showFailure)
export const deleteThread = (thread: Thread, isPost: boolean) => {
  if (!confirm(`Delete the ${isPost ? 'post' : 'thread'} “${thread.name}” with all its messages? This cannot be undone.`)) return
  requestThread('delete_thread', { thread_id: thread.id }, 'thread_delete_success').catch(showFailure)
}
