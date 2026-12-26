import { defineAsyncComponent, type Component } from 'vue'
import type { Channel } from '../../stores/chat'
import type { ServerPermission } from '../../utils/serverPermissions'
import { isCallChannel } from '../../utils/voiceChannels'

export type ChannelSettingsTarget = { type: 'channel' | 'category'; id: string }

/**
 * A page of the window that edits a channel or category. The component gets the target as `target`, saves on its own, and
 * emits `dirty` with whether it has unsaved changes. It stays alive while the window is open.
 */
export type ChannelSettingsSection = {
  id: string
  label: string
  /** Whether the page exists for this channel, or for a category if there is no channel. */
  applies?: (channel: Channel | null) => boolean
  /** What the member needs in the channel. Without it, that is `manage_channels`. */
  permission?: ServerPermission
  component: Component
}

export const channelSettingsSections: ChannelSettingsSection[] = [
  { id: 'overview', label: 'Overview', component: defineAsyncComponent(() => import('./channel/OverviewSection.vue')) },
  {
    id: 'voice',
    label: 'Voice',
    // Older servers have no such settings.
    applies: (channel) => !!channel && isCallChannel(channel) && channel.user_limit !== undefined,
    component: defineAsyncComponent(() => import('./channel/VoiceSection.vue'))
  },
  {
    id: 'forum',
    label: 'Tags',
    applies: (channel) => channel?.type === 'forum',
    component: defineAsyncComponent(() => import('./channel/ForumSection.vue'))
  },
  { id: 'permissions', label: 'Permissions', component: defineAsyncComponent(() => import('./channel/PermissionsSection.vue')) },
  {
    id: 'webhooks',
    label: 'Webhooks',
    applies: (channel) => channel?.type === 'text',
    permission: 'manage_webhooks',
    component: defineAsyncComponent(() => import('./channel/WebhooksSection.vue'))
  }
]
