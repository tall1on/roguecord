import { PHONE_LAYOUT_QUERY } from '../composables/usePhoneLayout'
import router from '../router'
import { useChatStore } from '../stores/chat'
import { useCallHostStore } from '../stores/callHost'
import { onServerEvent } from '../stores/serverEvents'
import { useVoiceControlStore } from '../stores/voiceControl'
import { useWebRtcStore } from '../stores/webrtc'
import { showNavigationNotice } from './messageNavigation'

/** Phones show the lists or what was opened, see `usePhonePane`. */
const openHash = () => window.matchMedia(PHONE_LAYOUT_QUERY).matches ? '#open' : ''

/** The app only knows some of the threads. */
const openUnknownThread = async (id: string) => {
  const chat = useChatStore()
  if (!chat.hasThreadSupport) return
  const found = await chat.loadThread(id).catch(() => null)
  if (found) goToChannel(id)
  else showNavigationNotice('You cannot open this channel.')
}

/** Opens a channel or thread from anywhere in the app. Voice channels are joined, like with a click in the list. */
export const goToChannel = (channelId: string) => {
  const chat = useChatStore()
  const channel = chat.channels.find(({ id }) => id === channelId)
  if (!channel) return void openUnknownThread(channelId)
  if (channel.type === 'voice' || channel.type === 'drive') {
    chat.setActiveVoicePanel(channelId)
    if (useVoiceControlStore().canJoin(channelId)) void useWebRtcStore().joinVoiceChannel(channelId)
  } else chat.setActiveChannel(channelId)
  void router.push({ name: 'home', hash: openHash() })
}

export const goToServer = (address: string) => {
  const chat = useChatStore()
  void router.push({ name: 'home' })
  const active = chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)
  if (active?.address !== address || !chat.isConnected) chat.connect(address)
}

/** Opens a channel that can be on another server. */
export const goToChannelOn = (address: string | null | undefined, channelId: string) => {
  const chat = useChatStore()
  const active = chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)
  if (chat.channels.some(({ id }) => id === channelId) || (chat.hasThreadSupport && active?.address === address)) return goToChannel(channelId)
  if (!address || !chat.savedConnections.some((connection) => connection.address === address)) return
  goToServer(address)
  const stop = onServerEvent('channels_list', () => {
    stop()
    if (chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)?.address === address) goToChannel(channelId)
  })
}

/** Back to the channel of the current call. */
export const goToCall = () => {
  const channelId = useWebRtcStore().activeVoiceChannelId
  if (channelId) goToChannelOn(useCallHostStore().address, channelId)
}

export const goToPrivateMessages = (fingerprint?: string) => {
  const chat = useChatStore()
  const me = chat.identityInfo?.fingerprint
  if (fingerprint && me) goToConversation([me, fingerprint].sort().join(':'))
  else void router.push({ name: 'messages' })
}

/** Opens a private conversation by the fingerprints of everybody in it. */
export const goToConversation = (thread: string) => {
  useChatStore().inbox.activeThread = thread
  void router.push({ name: 'messages', hash: openHash() })
}
