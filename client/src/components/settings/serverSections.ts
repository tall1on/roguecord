import { defineAsyncComponent, type Component } from 'vue'
import type { useChatStore } from '../../stores/chat'
import { useCommunityStore } from '../../stores/community'
import { useExpressionsStore } from '../../stores/expressions'
import { useModerationStore } from '../../stores/moderation'
import { useServerTagsStore } from '../../stores/serverTags'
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
    id: 'join-settings',
    label: 'Who May Join',
    title: 'Who May Join',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/JoinSection.vue'))
  },
  {
    id: 'server-tag',
    label: 'Server Tag',
    title: 'Server Tag',
    group: 'server',
    allowed: (chat) => useServerTagsStore().supported && chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/TagSection.vue'))
  },
  {
    id: 'inbox-settings',
    label: 'Private Messages',
    title: 'Private Messages',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/InboxSection.vue'))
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
    id: 'expressions',
    label: 'Emoji & Sounds',
    title: 'Emoji, Stickers & Sounds',
    group: 'server',
    allowed: () => useExpressionsStore().mayManage,
    component: defineAsyncComponent(() => import('./server/ExpressionsSection.vue'))
  },
  {
    id: 'afk-settings',
    label: 'AFK Channel',
    title: 'AFK Channel',
    group: 'server',
    allowed: (chat) => chat.currentUserHasPermission('manage_server_settings') && supportsVoiceSettings(chat.channels),
    component: defineAsyncComponent(() => import('./server/AfkSection.vue'))
  },
  {
    id: 'complaints',
    label: 'Complaints',
    title: 'Complaints',
    group: 'moderation',
    allowed: () => useModerationStore().canHandleComplaints,
    component: defineAsyncComponent(() => import('./server/ComplaintsSection.vue'))
  },
  {
    id: 'bans',
    label: 'Bans',
    title: 'Bans',
    group: 'moderation',
    allowed: (chat) => useModerationStore().supported && chat.currentUserHasPermission('ban_members'),
    component: defineAsyncComponent(() => import('./server/BansSection.vue'))
  },
  {
    id: 'automod',
    label: 'AutoMod',
    title: 'AutoMod',
    group: 'moderation',
    allowed: (chat) => useCommunityStore().supported && chat.currentUserHasPermission('manage_automod'),
    component: defineAsyncComponent(() => import('./server/AutomodSection.vue'))
  },
  {
    id: 'raids',
    label: 'Raid Protection',
    title: 'Raid Protection',
    group: 'moderation',
    allowed: (chat) => useCommunityStore().supported && chat.currentUserHasPermission('manage_automod'),
    component: defineAsyncComponent(() => import('./server/RaidSection.vue'))
  },
  {
    id: 'audit-log',
    label: 'Audit Log',
    title: 'Audit Log',
    group: 'moderation',
    allowed: (chat) => useModerationStore().supported && chat.currentUserHasPermission('view_audit_log'),
    component: defineAsyncComponent(() => import('./server/AuditLogSection.vue'))
  },
  {
    id: 'bots',
    label: 'Bots',
    title: 'Bots',
    group: 'server',
    // Older servers do not say who is a bot.
    allowed: (chat) => chat.currentUser?.is_bot !== undefined && chat.currentUserHasPermission('manage_bots'),
    component: defineAsyncComponent(() => import('./server/BotsSection.vue'))
  },
  {
    id: 'assistants',
    label: 'AI Assistants',
    title: 'AI Assistants',
    group: 'server',
    allowed: (chat) => chat.currentUser?.is_bot !== undefined && (chat.currentUserHasPermission('manage_bots') || chat.currentUserHasPermission('manage_server_settings')),
    component: defineAsyncComponent(() => import('./server/AssistantsSection.vue'))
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
  },
  {
    id: 'welcome',
    label: 'Welcome',
    title: 'Welcome',
    group: 'members',
    allowed: (chat) => useCommunityStore().supported && chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/WelcomeSection.vue'))
  },
  {
    id: 'member-rules',
    label: 'Rules',
    title: 'Rules for New Members',
    group: 'members',
    allowed: (chat) => useCommunityStore().supported && chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/MemberRulesSection.vue'))
  },
  {
    id: 'questions',
    label: 'Questions',
    title: 'Questions for New Members',
    group: 'members',
    allowed: (chat) => useCommunityStore().supported && chat.currentUserHasPermission('manage_server_settings'),
    component: defineAsyncComponent(() => import('./server/QuestionsSection.vue'))
  }
]

export const canOpenServerSettings = (chat: ChatStore) => serverSettingsSections.some((section) => section.allowed(chat))
