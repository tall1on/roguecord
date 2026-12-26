import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { notificationPrivacy, showDesktopNotification } from '../utils/desktopNotifications'
import {
  isMuted, nextUnmute, resolveNotifications, wantsNotification, type NotificationLevel, type NotificationSetting
} from '../utils/notificationRules'
import { storedRef } from '../utils/preferences'
import { threadKey, type Letter } from '../utils/inboxTypes'
import { playSound } from '../utils/sounds'
import { useChatStore, type Message } from './chat'
import { useMessageTextStore } from './messageText'
import { onServerEvent, onServerReset } from './serverEvents'
import { useWebRtcStore } from './webrtc'

const MAX_TEXT = 200
/** The router brings the whole interface with it, which a store must not need. */
const loadNavigation = () => import('../ui/navigation')
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/** Also play the message sound for the channel that is being read. */
export const soundWhileReading = storedRef('settings:notifications:soundWhileReading', true)

type Changes = { level?: NotificationLevel | null; suppress_everyone?: boolean | null; mute_for?: number | null }

/** What the member wants to hear about. The server keeps it, so that all their devices agree. */
export const useNotificationsStore = defineStore('notifications', () => {
  const chat = useChatStore()
  const webrtc = useWebRtcStore()
  const messageText = useMessageTextStore()
  const settings = ref<NotificationSetting[]>([])
  /** Whether the server knows these settings. */
  const available = ref(false)
  /** The clock of the server compared to ours. */
  let offset = 0
  const now = ref(Date.now())
  const readClock = () => { now.value = Date.now() + offset }

  onServerEvent('authenticated', () => { chat.send('get_notification_settings') })
  onServerEvent('notification_settings', (payload) => {
    offset = payload.now - Date.now()
    readClock()
    settings.value = payload.settings
    available.value = true
  })
  onServerReset(() => {
    settings.value = []
    available.value = false
  })

  let timer: number | undefined
  watch([settings, now], () => {
    window.clearTimeout(timer)
    const end = nextUnmute(settings.value, now.value)
    if (end !== null) timer = window.setTimeout(readClock, Math.min(end - now.value + 50, MAX_TIMEOUT_MS))
  })

  const get = (channelId: string | null) => settings.value.find((entry) => (entry.channel_id ?? null) === channelId)
  const isChannelMuted = (channelId: string) => resolveNotifications(settings.value, channelId, now.value).muted
  const isServerMuted = computed(() => isMuted(get(null), now.value))
  const mutedChannelIds = computed(() => new Set(chat.channels.filter(({ id }) => isChannelMuted(id)).map(({ id }) => id)))
  /** Without the muted ones. */
  const unreadChannelIds = computed(() => [...chat.unreadChannelIds].filter((id) => !mutedChannelIds.value.has(id)))

  const change = (channelId: string | null, changes: Changes) => chat.send('set_notification_settings', { channel_id: channelId, ...changes })
  const markRead = (channelId?: string) => chat.send('mark_channels_read', { channel_id: channelId })

  const describe = (message: Message) => {
    const channel = chat.channels.find(({ id }) => id === message.channel_id)
    const author = message.user?.username || 'Somebody'
    const server = chat.server?.title || 'Roguecord'
    if (notificationPrivacy.value === 'nothing') return { title: 'New message', body: server }
    const title = `${author} in #${channel?.name ?? 'channel'}`
    if (notificationPrivacy.value === 'sender') return { title, body: server }
    const text = messageText.toPlain(message.content, { preview: true })
    return { title, body: text ? (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text) : 'Sent an attachment' }
  }

  const doNotDisturb = () => chat.getUserPresenceStatus(chat.currentUser) === 'dnd'

  /** For every new message of somebody else. */
  const notifyMessage = (message: Message) => {
    readClock()
    if (doNotDisturb() || !wantsNotification(message, chat.currentUser, resolveNotifications(settings.value, message.channel_id, now.value))) return
    const reading = chat.isReadingChannel(message.channel_id)
    if (!webrtc.isDeafened && (!reading || soundWhileReading.value)) playSound('message')
    if (reading) return
    const address = chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)?.address
    showDesktopNotification({
      ...describe(message),
      tag: `channel:${message.channel_id}`,
      onOpen: () => openChannel(message.channel_id, address)
    })
  }

  /** For messages on a server that is not open. That server already checked what the member wants to hear about. */
  const notifyElsewhere = (address: string, serverName: string, message: { channel_id: string; channel: string; author: string; text: string }) => {
    if (!webrtc.isDeafened) playSound('message')
    const title = `${message.author} in #${message.channel}`
    showDesktopNotification({
      ...(notificationPrivacy.value === 'nothing' ? { title: 'New message', body: serverName }
        : { title, body: notificationPrivacy.value === 'sender' ? serverName : `${message.text || 'Sent an attachment'}\n${serverName}` }),
      tag: `channel:${message.channel_id}`,
      onOpen: () => openChannel(message.channel_id, address)
    })
  }

  /** The member can be on another server by the time they click. */
  const openChannel = async (channelId: string, address: string | undefined) => (await loadNavigation()).goToChannelOn(address, channelId)

  /** Something new in a private conversation. The text itself never leaves the app. */
  const notifyPrivate = (event: string, letter: Letter, hint = 'Open Roguecord to read it.') => {
    if (doNotDisturb()) return
    const thread = threadKey(letter.members)
    const reading = chat.inbox.readThread === thread && document.hasFocus()
    if (!webrtc.isDeafened && (!reading || soundWhileReading.value)) playSound('privateMessage')
    if (reading) return
    const name = chat.inbox.contacts.find(({ id }) => id === letter.sender)?.name ?? letter.names[letter.sender]
    showDesktopNotification({
      title: name && notificationPrivacy.value !== 'nothing' ? `${event} from ${name}` : event,
      body: hint,
      tag: `private:${thread}`,
      onOpen: async () => (await loadNavigation()).goToConversation(thread)
    })
  }
  const notifyPrivateMessage = (letter: Letter) => {
    // Calls ring instead.
    if (!letter.call) notifyPrivate('New private message', letter)
  }

  return {
    settings, available, isServerMuted, mutedChannelIds, unreadChannelIds,
    get, isChannelMuted, change, markRead, notifyMessage, notifyElsewhere, notifyPrivate, notifyPrivateMessage, doNotDisturb
  }
})
