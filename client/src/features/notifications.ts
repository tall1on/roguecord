import { AtSign, Bell, BellOff, CheckCheck } from 'lucide-vue-next'
import type { Channel } from '../stores/chat'
import { useChatStore } from '../stores/chat'
import { useNotificationsStore } from '../stores/notifications'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { LEVEL_LABELS, MUTE_DURATIONS } from '../utils/notificationLabels'

const hasMessages = (channel: Channel) => channel.type === 'text' || channel.type === 'rss'

export const startNotifications = () => {
  const chat = useChatStore()
  const notifications = useNotificationsStore()

  addMenuSection('channel', {
    id: 'read',
    order: 100,
    items: ({ channel }) => notifications.available && hasMessages(channel)
      ? [{ id: 'mark-read', label: 'Mark as read', icon: CheckCheck, disabled: !chat.unreadChannelIds.has(channel.id), run: () => notifications.markRead(channel.id) }]
      : []
  })

  addMenuSection('channel', {
    id: 'notifications',
    title: 'Notifications',
    order: 200,
    items: ({ channel }): MenuItem[] => {
      if (!notifications.available || !hasMessages(channel)) return []
      const own = notifications.get(channel.id)
      const level = own?.level ?? null
      const suppressed = own?.suppress_everyone ?? notifications.get(null)?.suppress_everyone ?? false
      return [
        ...([null, 'all', 'mentions', 'none'] as const).map((value) => ({
          id: `level-${value}`,
          label: value ? LEVEL_LABELS[value] : 'Like the server',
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
      if (!notifications.available || !hasMessages(channel)) return []
      const ownMute = notifications.get(channel.id)?.muted_until ?? null
      if (ownMute !== null && notifications.isChannelMuted(channel.id) && !notifications.isServerMuted) {
        return [{ id: 'unmute', label: 'Unmute channel', icon: Bell, run: () => notifications.change(channel.id, { mute_for: null }) }]
      }
      return MUTE_DURATIONS.map(([label, seconds]) => ({
        id: `mute-${seconds}`, label, icon: BellOff, run: () => notifications.change(channel.id, { mute_for: seconds })
      }))
    }
  })
}
