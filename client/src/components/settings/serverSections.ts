import { defineAsyncComponent, type Component } from 'vue'
import type { useChatStore } from '../../stores/chat'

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
    id: 'join-settings',
    label: 'Who May Join',
    title: 'Who May Join',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/JoinSection.vue'))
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
    id: 'invites',
    label: 'Invites',
    title: 'Invites',
    group: 'members',
    allowed: (chat) => chat.currentUserHasPermission('manage_invites'),
    component: defineAsyncComponent(() => import('./server/InvitesSection.vue'))
  },
  {
    id: 'privilege-keys',
    label: 'Privilege Keys',
    title: 'Privilege Keys',
    group: 'members',
    allowed: (chat) => chat.currentUserHasPermission('manage_roles'),
    component: defineAsyncComponent(() => import('./server/PrivilegeKeysSection.vue'))
  }
]

export const canOpenServerSettings = (chat: ChatStore) => serverSettingsSections.some((section) => section.allowed(chat))
