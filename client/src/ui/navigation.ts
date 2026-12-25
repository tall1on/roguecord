import { PHONE_LAYOUT_QUERY } from '../composables/usePhoneLayout'
import router from '../router'
import { useChatStore } from '../stores/chat'
import { useVoiceControlStore } from '../stores/voiceControl'
import { useWebRtcStore } from '../stores/webrtc'

/** Phones show the lists or what was opened, see `usePhonePane`. */
const openHash = () => window.matchMedia(PHONE_LAYOUT_QUERY).matches ? '#open' : ''

/** Opens a channel from anywhere in the app. Voice channels are joined, like with a click in the list. */
export const goToChannel = (channelId: string) => {
  const chat = useChatStore()
  const channel = chat.channels.find(({ id }) => id === channelId)
  if (!channel) return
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

export const goToPrivateMessages = (fingerprint?: string) => {
  const chat = useChatStore()
  const me = chat.identityInfo?.fingerprint
  if (fingerprint && me) chat.inbox.activeThread = [me, fingerprint].sort().join(':')
  void router.push({ name: 'messages', hash: fingerprint ? openHash() : '' })
}
