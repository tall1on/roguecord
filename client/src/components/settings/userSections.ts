import { defineAsyncComponent, type Component } from 'vue'
import { useCommunityStore } from '../../stores/community'

export type UserSettingsSection = {
  id: string
  label: string
  title: string
  description: string
  component: Component
  /** Draws a line above this entry. */
  divided?: boolean
  /** Left out while this is false. */
  shown?: () => boolean
}

export const userSettingsSections: UserSettingsSection[] = [
  {
    id: 'general',
    label: 'General',
    title: 'General Settings',
    description: 'Basic client behavior and profile defaults.',
    component: defineAsyncComponent(() => import('./user/GeneralSection.vue'))
  },
  {
    id: 'appearance',
    label: 'Appearance',
    title: 'Appearance',
    description: 'Theme, colours, text size and how messages look.',
    component: defineAsyncComponent(() => import('./user/AppearanceSection.vue'))
  },
  {
    id: 'notifications',
    label: 'Notifications',
    title: 'Notifications',
    description: 'What you hear and see when somebody writes.',
    component: defineAsyncComponent(() => import('./user/NotificationsSection.vue'))
  },
  {
    id: 'keybinds',
    label: 'Keybinds',
    title: 'Keybinds',
    description: 'Click on a key to change it.',
    component: defineAsyncComponent(() => import('./user/KeybindsSection.vue'))
  },
  {
    id: 'audio',
    label: 'Audio & Voice',
    title: 'Audio & Voice',
    description: 'Input/output devices, gain and voice cleanup.',
    component: defineAsyncComponent(() => import('./user/AudioSection.vue'))
  },
  {
    id: 'drive',
    label: 'Drive Together',
    title: 'Drive Together',
    description: 'Pick the car image shown for you as a driver on Drive Together maps.',
    component: defineAsyncComponent(() => import('./user/DriveSection.vue'))
  },
  {
    id: 'connections',
    label: 'Connections',
    title: 'Connections',
    description: 'Manage your saved servers and quick connect.',
    component: defineAsyncComponent(() => import('./user/ConnectionsSection.vue'))
  },
  {
    id: 'server-tag',
    label: 'Server Tag',
    title: 'Server Tag',
    description: 'Show off one of your servers next to your name. Whoever clicks the tag can join it.',
    component: defineAsyncComponent(() => import('./user/ServerTagSection.vue'))
  },
  {
    id: 'identity',
    label: 'Identity',
    title: 'Client Identity',
    description: 'Export or replace the cryptographic identity used to authenticate this client.',
    component: defineAsyncComponent(() => import('./user/IdentitySection.vue'))
  },
  {
    id: 'server-roles',
    label: 'Roles & Channels',
    title: 'Roles & Channels',
    description: 'Your answers on this server decide which roles you have and which channels you see.',
    component: defineAsyncComponent(() => import('./user/RolesAndChannelsSection.vue')),
    shown: () => !!useCommunityStore().state.questions
  },
  {
    id: 'server',
    label: 'Server Tools',
    title: 'Server Tools',
    description: 'Admin and maintenance actions for active servers.',
    component: defineAsyncComponent(() => import('./user/ServerToolsSection.vue')),
    divided: true
  }
]
