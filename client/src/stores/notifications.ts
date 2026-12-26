import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { notify } from '../ui/notices'
import { notificationPrivacy, showDesktopNotification } from '../utils/desktopNotifications'
import { withThreadSettings } from '../utils/channelRules'
import {
  isMuted, nextUnmute, resolveNotifications, wantsNotification, type NotificationLevel, type NotificationSetting
} from '../utils/notificationRules'
import { nameWithBadge } from '../utils/messageOrigins'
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
  /** A thread is like its channel, apart from what is set for it alone. */
  const resolve = (channelId: string) => {
    const parentId = chat.threads.get(channelId)?.parent_id
    return resolveNotifications(parentId ? withThreadSettings(settings.value, channelId, parentId, now.value) : settings.value, channelId, now.value)
  }
  const isChannelMuted = (channelId: string) => resolve(channelId).muted
  const isServerMuted = computed(() => isMuted(get(null), now.value))
  const mutedChannelIds = computed(() => new Set(chat.channels.filter(({ id }) => isChannelMuted(id)).map(({ id }) => id)))
  /** Without the muted ones. */
  const unreadChannelIds = computed(() => [...chat.unreadChannelIds].filter((id) => !mutedChannelIds.value.has(id)))

  const change = (channelId: string | null, changes: Changes) => chat.send('set_notification_settings', { channel_id: channelId, ...changes })
  const markRead = (channelId?: string) => chat.send('mark_channels_read', { channel_id: channelId })

  const describe = (message: Message) => {
    const channel = chat.channels.find(({ id }) => id === message.channel_id)
    const author = nameWithBadge(message.user)
    const server = chat.server?.title || 'Roguecord'
    if (notificationPrivacy.value === 'nothing') return { title: 'New message', body: server }
    const title = `${author} in ${channel?.type === 'thread' ? '' : '#'}${channel?.name ?? 'channel'}`
    if (notificationPrivacy.value === 'sender') return { title, body: server }
    const text = messageText.toPlain(message.content || message.embed_text || '', { preview: true })
    return { title, body: text ? (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text) : 'Sent an attachment' }
  }

  const doNotDisturb = () => chat.getUserPresenceStatus(chat.currentUser) === 'dnd'

  /** For every new message of somebody else. */
  const notifyMessage = (message: Message) => {
    readClock()
    if (doNotDisturb() || !wantsNotification(message, chat.currentUser, resolve(message.channel_id))) return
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

  /** Events in a channel follow its settings, all others those of the server. */
  const wantsEvents = (channelId: string | null) => {
    readClock()
    const { muted, level } = resolveNotifications(settings.value, channelId ?? '', now.value)
    return !doNotDisturb() && !muted && level !== 'none'
  }

  /** About an event that the member is interested in. With `channelId` they can join right away. */
  const notifyEvent = (
    { text, serverName, tag, address, eventId, channelId }: { text: string; serverName?: string; tag: string; address: string; eventId: string; channelId: string | null }
  ) => {
    if (!webrtc.isDeafened) playSound('message')
    const join = () => openChannel(channelId!, address)
    const showDetails = async () => (await import('../ui/eventDialogs')).openEventOn(address, eventId)
    notify(serverName ? `${text} (${serverName})` : text, channelId ? { label: 'Join', run: join } : { label: 'Show', run: showDetails })
    const server = serverName ?? chat.server?.title ?? 'Roguecord'
    showDesktopNotification({
      ...(notificationPrivacy.value === 'nothing' ? { title: 'An event', body: server } : { title: text, body: server }),
      tag,
      onOpen: channelId ? join : showDetails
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
    get, isChannelMuted, change, markRead, notifyMessage, notifyElsewhere, notifyPrivate, notifyPrivateMessage, wantsEvents, notifyEvent, doNotDisturb
  }
})
