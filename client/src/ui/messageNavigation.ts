import { ref, shallowRef } from 'vue'
import { useChatStore } from '../stores/chat'

/** Where the message list goes as soon as it has the message. Without a message, that is the end. */
export const scrollTarget = shallowRef<{ channelId: string; messageId: string | null; highlight: boolean } | null>(null)

/** The first message in view while somebody reads old ones. Null at the end of the list. */
let readingPosition: { channelId: string; messageId: string } | null = null
export const setReadingPosition = (position: typeof readingPosition) => { readingPosition = position }

/** Why a jump did not work. It goes away by itself. */
export const navigationNotice = ref('')
let noticeTimer: ReturnType<typeof setTimeout> | undefined
export const showNavigationNotice = (text: string) => {
  clearTimeout(noticeTimer)
  navigationNotice.value = text
  noticeTimer = setTimeout(() => { navigationNotice.value = '' }, 4000)
}

const loadAround = async (channelId: string, messageId: string) => {
  const chat = useChatStore()
  chat.expectMessagesAround(channelId, messageId)
  try {
    await chat.request('get_messages', { channel_id: channelId, around_id: messageId }, ({ type, payload }) =>
      type === 'messages_list' && payload.channel_id === channelId && payload.request_around_id === messageId ? true : null)
  } catch (error) {
    chat.giveUpMessagesAround(channelId, messageId)
    throw error
  }
}

/** Opens the channel of a message and shows the message, however old it is. */
export const jumpToMessage = async (channelId: string, messageId: string) => {
  const chat = useChatStore()
  const panel = chat.activeMainPanel
  if (panel.type !== 'text' || panel.channelId !== channelId) {
    const isKnown = () => chat.channels.some((channel) => channel.id === channelId)
    // It can be in a thread that was never opened here.
    if (!isKnown()) await chat.loadThread(channelId).catch(() => null)
    if (!isKnown()) return showNavigationNotice('You cannot open this channel.')
    chat.setActiveChannel(channelId)
  }
  if (!chat.messages[channelId]?.some((message) => message.id === messageId)) {
    if (!chat.hasMessageTools) return showNavigationNotice('This server cannot show older messages like that yet.')
    try {
      await loadAround(channelId, messageId)
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      return showNavigationNotice(text === 'Message not found' ? 'This message does not exist anymore.' : `Could not open the message: ${text}`)
    }
  }
  // Something else can have been opened meanwhile.
  if (chat.activeMainPanel.channelId === channelId) scrollTarget.value = { channelId, messageId, highlight: true }
}

/** Shows the end of the channel, and loads it if the list is somewhere in the past. */
export const returnToNewest = (channelId: string) => {
  const chat = useChatStore()
  if (chat.hasNewerMessagesForChannel(channelId)) chat.loadNewestMessages(channelId)
  scrollTarget.value = { channelId, messageId: null, highlight: false }
}

/** After a reconnect the newest messages are loaded. Whoever was reading older ones stays there. */
export const keepReadingPosition = () => {
  const chat = useChatStore()
  const position = readingPosition
  if (!position || !chat.hasMessageTools || chat.activeMainPanel.channelId !== position.channelId) return
  void loadAround(position.channelId, position.messageId).catch(() => {})
}

export const resetMessageNavigation = () => {
  scrollTarget.value = null
  readingPosition = null
  navigationNotice.value = ''
}
