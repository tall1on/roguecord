import { useChatStore } from '../stores/chat'

const MAX_PAGES = 40
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const waitFor = async (condition: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (condition()) return true
  return false
}

/** Opens the channel of a message and scrolls to it, loading older messages up to a limit. False if it was not found. */
export const openMessage = async (channelId: string, messageId: string): Promise<boolean> => {
  const chat = useChatStore()
  if (!chat.channels.some(({ id }) => id === channelId)) return false
  chat.setActiveChannel(channelId)
  const isLoaded = () => chat.messages[channelId]?.some(({ id }) => id === messageId)
  if (!await waitFor(() => !chat.isLoadingMessagesForChannel(channelId))) return false
  for (let page = 0; !isLoaded() && page < MAX_PAGES; page++) {
    if (chat.activeChannelId !== channelId || !chat.loadOlderMessages(channelId)) break
    if (!await waitFor(() => !chat.isLoadingMessagesForChannel(channelId))) break
  }
  const find = () => document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
  if (!isLoaded() || !await waitFor(find, 3000)) return false
  // The list goes to its end once after opening a channel.
  await sleep(150)
  const element = find()
  element?.scrollIntoView({ block: 'center' })
  element?.animate([{ backgroundColor: 'rgb(99 102 241 / 0.35)' }, { backgroundColor: 'transparent' }], { duration: 2500 })
  return !!element
}
