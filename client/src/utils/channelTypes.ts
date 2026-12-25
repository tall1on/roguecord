import { Car, Folder, Hash, Rss, Volume2 } from 'lucide-vue-next'
import type { Component } from 'vue'
import type { Channel } from '../stores/chat'

export type ChannelTypeInfo = { type: Channel['type']; label: string; description: string; icon: Component; createLabel: string }

export const channelTypes: ChannelTypeInfo[] = [
  { type: 'text', label: 'Text Channel', description: 'Send messages, images, GIFs, emoji, opinions, and puns', icon: Hash, createLabel: 'Create text channel' },
  { type: 'voice', label: 'Voice Channel', description: 'Hang out together with voice, video, and screen share', icon: Volume2, createLabel: 'Create voice channel' },
  { type: 'drive', label: 'Drive Together', description: 'Voice and live GPS on a shared map, without screen sharing', icon: Car, createLabel: 'Create Drive Together channel' },
  { type: 'rss', label: 'RSS Feed', description: 'Automatically post updates from an RSS/Atom feed', icon: Rss, createLabel: 'Create RSS channel' },
  { type: 'folder', label: 'Folder', description: 'Upload and download files in a shared folder channel', icon: Folder, createLabel: 'Create folder channel' }
]

export const getChannelIcon = (type: Channel['type']): Component => channelTypes.find((entry) => entry.type === type)?.icon ?? Hash
