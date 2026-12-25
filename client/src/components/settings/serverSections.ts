import { defineAsyncComponent, type Component } from 'vue'
import type { useChatStore } from '../../stores/chat'
import { supportsVoiceSettings } from '../../utils/voiceChannels'

type ChatStore = ReturnType<typeof useChatStore>

export type ServerSettingsSection = {
  id: string
  label: string
  title: string
  group: 'server' | 'members' | 'moderation'
  /** Whether the member may open it. */
  allowed: (chat: ChatStore) => boolean
  component: Component
  /** Part of the form with the shared Save button (`useServerSettingsForm`). Other sections save on their own. */
  sharedForm?: boolean
}

export const serverSettingsGroups: { id: ServerSettingsSection['group']; label: string }[] = [
  { id: 'server', label: 'Server Settings' },
  { id: 'members', label: 'Members' },
  { id: 'moderation', label: 'Moderation' }
]

export const serverSettingsSections: ServerSettingsSection[] = [
  {
    id: 'general-settings',
    label: 'General Settings',
    title: 'Server Overview',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/GeneralSection.vue')),
    sharedForm: true
  },
  {
    id: 'role-settings',
    label: 'Roles',
    title: 'Role Management',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_roles'),
    component: defineAsyncComponent(() => import('./server/RolesSection.vue')),
    sharedForm: true
  },
  {
    id: 'storage-settings',
    label: 'Storage / S3',
    title: 'Storage Settings',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_storage_settings'),
    component: defineAsyncComponent(() => import('./server/StorageSection.vue')),
    sharedForm: true
  },
  {
    id: 'afk-settings',
    label: 'AFK Channel',
    title: 'AFK Channel',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings') && supportsVoiceSettings(chat.channels),
    component: defineAsyncComponent(() => import('./server/AfkSection.vue'))
  }
]

export const canOpenServerSettings = (chat: ChatStore) => serverSettingsSections.some((section) => section.allowed(chat))
