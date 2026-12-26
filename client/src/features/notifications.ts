import { AtSign, Bell, BellOff, CheckCheck } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { useNotificationsStore } from '../stores/notifications'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { hasMessages, type ChannelType } from '../utils/channelRules'
import { LEVEL_LABELS, MUTE_DURATIONS } from '../utils/notificationLabels'

/** The posts of a forum follow its settings. */
const hasSettings = (type: ChannelType) => hasMessages(type) || type === 'forum'

export const startNotifications = () => {
  const chat = useChatStore()
  const notifications = useNotificationsStore()

  addMenuSection('channel', {
    id: 'read',
    order: 100,
    items: ({ channel }) => notifications.available && hasMessages(channel.type)
      ? [{ id: 'mark-read', label: 'Mark as read', icon: CheckCheck, disabled: !chat.unreadChannelIds.has(channel.id), run: () => notifications.markRead(channel.id) }]
      : []
  })

  addMenuSection('channel', {
    id: 'notifications',
    title: 'Notifications',
    order: 200,
    items: ({ channel }): MenuItem[] => {
      if (!notifications.available || !hasSettings(channel.type)) return []
      const own = notifications.get(channel.id)
      const level = own?.level ?? null
      const parentId = chat.threads.get(channel.id)?.parent_id
      const suppressed = own?.suppress_everyone ?? (parentId ? notifications.get(parentId)?.suppress_everyone : null) ?? notifications.get(null)?.suppress_everyone ?? false
      return [
        ...([null, 'all', 'mentions', 'none'] as const).map((value) => ({
          id: `level-${value}`,
          label: value ? LEVEL_LABELS[value] : parentId ? 'Like the channel' : 'Like the server',
          icon: value === 'none' ? BellOff : value === 'mentions' ? AtSign : Bell,
          hint: level === value ? 'On' : '',
          keepOpen: true,
          run: () => notifications.change(channel.id, { level: value })
        })),
        {
          id: 'suppress-everyone',
          label: 'Ignore @everyone',
          icon: AtSign,
          hint: suppressed ? 'On' : 'Off',
          keepOpen: true,
          run: () => notifications.change(channel.id, { suppress_everyone: !suppressed })
        }
      ]
    }
  })

  addMenuSection('channel', {
    id: 'mute',
    title: 'Mute',
    order: 210,
    items: ({ channel }): MenuItem[] => {
      if (!notifications.available || !hasSettings(channel.type)) return []
      const ownMute = notifications.get(channel.id)?.muted_until ?? null
      if (ownMute !== null && notifications.isChannelMuted(channel.id) && !notifications.isServerMuted) {
        return [{ id: 'unmute', label: channel.type === 'thread' ? 'Unmute thread' : 'Unmute channel', icon: Bell, run: () => notifications.change(channel.id, { mute_for: null }) }]
      }
      return MUTE_DURATIONS.map(([label, seconds]) => ({
        id: `mute-${seconds}`, label, icon: BellOff, run: () => notifications.change(channel.id, { mute_for: seconds })
      }))
    }
  })
}
