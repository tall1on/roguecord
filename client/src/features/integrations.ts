import { Webhook } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { useSlashCommandStore } from '../stores/slashCommands'
import { openChannelSettings } from '../ui/channelDialogs'
import { addMenuSection } from '../ui/menus'

export const startIntegrations = () => {
  const chat = useChatStore()
  useSlashCommandStore().listen()

  // Whoever can edit the channel finds the page there.
  addMenuSection('channel', {
    id: 'webhooks',
    order: 460,
    items: ({ channel }) => channel.type === 'text' && chat.hasChannelPermissions
      && chat.canInChannel(channel.id, 'manage_webhooks') && !chat.canInChannel(channel.id, 'manage_channels')
      ? [{ id: 'webhooks', label: 'Webhooks', icon: Webhook, run: () => openChannelSettings({ type: 'channel', id: channel.id }, 'webhooks') }]
      : []
  })
}
