import type { ActiveMainPanel, Channel } from '../stores/chat'
import { hasMessages } from './channelRules'

export type ChannelListChannelType = Channel['type']

export type ChannelListChannelInput = {
  id: string
  category_id: string | null
  name: string
  type: ChannelListChannelType
  position: number
  /** For a thread, its channel. */
  parent_id?: string
  locked?: boolean
  feed_url?: string | null
  allowed_role_ids?: string[]
  required_permissions?: string[]
}

export type ChannelListCategoryInput = {
  id: string
  name: string
  position: number
}

export type ChannelListRoleInput = {
  id: string
  key: string
  name: string
  permissions: string[]
  position: number
  isDefault: boolean
}

export type ChannelListActiveMainPanelInput = {
  type: ActiveMainPanel['type']
  channelId: string | null
}

export type ChannelListViewInput = {
  categories: ChannelListCategoryInput[]
  channels: ChannelListChannelInput[]
  /** Those that are listed below their channels, in this order. */
  threads?: ChannelListChannelInput[]
  roles: ChannelListRoleInput[]
  userRoleIds: string[]
  userRoleKeys: string[]
  userPermissions: string[]
  isAdmin: boolean
  canManageChannels: boolean
  collapsedCategoryIds: string[]
  unreadChannelIds: string[]
  mentionedChannelIds: string[]
  mutedChannelIds?: string[]
  activeMainPanel: ChannelListActiveMainPanelInput
  activeVoiceChannelId: string | null
  voiceParticipantChannelIds: string[]
  uncategorizedCategoryDeleted: boolean
  connectionId?: string | null
}

export type ChannelListViewChannel = ChannelListChannelInput & {
  isVisible: boolean
  isRendered: boolean
  isActive: boolean
  isUnread: boolean
  hasMention: boolean
  showUnreadIndicator: boolean
  baseRowClass: string
  iconClass: string
  showVoiceParticipants: boolean
  threads: ChannelListViewChannel[]
}

export type ChannelListViewCategory = {
  id: string
  name: string
  position: number
  isCollapsed: boolean
  showChannels: boolean
  totalChannelCount: number
  channels: ChannelListViewChannel[]
}

export type ChannelListViewUncategorized = {
  showSection: boolean
  totalChannelCount: number
  channels: ChannelListViewChannel[]
}

export type ChannelListView = {
  categories: ChannelListViewCategory[]
  uncategorized: ChannelListViewUncategorized
  canManageChannels: boolean
}

const ACTIVE_CHANNEL_ROW_CLASS = 'bg-zinc-800/80 text-white shadow-xs'
const UNREAD_CHANNEL_ROW_CLASS = 'text-white hover:bg-zinc-900/80'
const DEFAULT_CHANNEL_ROW_CLASS = 'hover:bg-zinc-900/60 text-zinc-400 hover:text-zinc-300'
const MUTED_CHANNEL_CLASS = 'opacity-50 hover:opacity-100'
const ACTIVE_CHANNEL_ICON_CLASS = 'text-white'
const DEFAULT_CHANNEL_ICON_CLASS = 'text-zinc-400 group-hover:text-zinc-300'

export const sortChannels = <T extends { position: number; name: string }>(channelList: readonly T[]): T[] => {
  return [...channelList].sort((a, b) => {
    if (a.position !== b.position) {
      return a.position - b.position
    }
    return a.name.localeCompare(b.name)
  })
}

const isChannelActiveForPanel = (
  channel: ChannelListChannelInput,
  activeMainPanel: ChannelListActiveMainPanelInput
): boolean => {
  if (hasMessages(channel.type)) {
    return activeMainPanel.type === 'text' && activeMainPanel.channelId === channel.id
  }

  if (channel.type === 'folder' || channel.type === 'forum') {
    return activeMainPanel.type === channel.type && activeMainPanel.channelId === channel.id
  }

  if (channel.type === 'voice' || channel.type === 'drive') {
    return activeMainPanel.type === 'voice' && activeMainPanel.channelId === channel.id
  }

  return false
}

const resolveChannelIconClass = (
  channel: ChannelListChannelInput,
  isActive: boolean,
  isHighlighted: boolean
): string => {
  if (hasMessages(channel.type)) {
    return isActive || isHighlighted ? ACTIVE_CHANNEL_ICON_CLASS : DEFAULT_CHANNEL_ICON_CLASS
  }

  if (channel.type === 'folder' || channel.type === 'forum' || channel.type === 'drive') {
    return isActive ? ACTIVE_CHANNEL_ICON_CLASS : DEFAULT_CHANNEL_ICON_CLASS
  }

  return DEFAULT_CHANNEL_ICON_CLASS
}

export const buildChannelListView = (input: ChannelListViewInput): ChannelListView => {
  const collapsedCategoryIdSet = new Set(input.collapsedCategoryIds)
  const unreadChannelIdSet = new Set(input.unreadChannelIds)
  const mutedChannelIdSet = new Set(input.mutedChannelIds)
  const mentionedChannelIdSet = new Set(input.mentionedChannelIds)
  const voiceParticipantChannelIdSet = new Set(input.voiceParticipantChannelIds)
  const userPermissionSet = new Set(input.userPermissions)

  const roleKeyById = new Map<string, string>()
  for (const role of input.roles) {
    if (role.id && role.key) {
      roleKeyById.set(role.id, role.key)
    }
  }

  const userRoleKeys = new Set(input.userRoleKeys.filter(Boolean))
  const userRoleIds = new Set(input.userRoleIds.filter(Boolean))
  for (const roleId of input.userRoleIds) {
    const roleKey = roleKeyById.get(roleId)
    if (roleKey) {
      userRoleKeys.add(roleKey)
    }
  }
  for (const role of input.roles) {
    if (role.id && role.key && userRoleKeys.has(role.key)) {
      userRoleIds.add(role.id)
    }
  }

  const isAdmin = input.isAdmin || Array.from(userRoleKeys).some((roleKey) => roleKey.trim().toLowerCase() === 'admin')

  const isChannelVisibleForUser = (channel: ChannelListChannelInput): boolean => {
    const requiredPermissions = channel.required_permissions
    if (Array.isArray(requiredPermissions) && requiredPermissions.length > 0) {
      if (!isAdmin && !requiredPermissions.every((permission) => userPermissionSet.has(permission))) {
        return false
      }
    }

    const allowedRoleIds = channel.allowed_role_ids
    if (Array.isArray(allowedRoleIds) && allowedRoleIds.length > 0) {
      if (!isAdmin && !allowedRoleIds.some((roleId) => userRoleIds.has(roleId) || userRoleKeys.has(roleId))) {
        return false
      }
    }

    return true
  }

  const activeChannelIds = new Set<string>()
  if (input.activeMainPanel.channelId) {
    activeChannelIds.add(input.activeMainPanel.channelId)
  }
  if (input.activeVoiceChannelId) {
    activeChannelIds.add(input.activeVoiceChannelId)
  }

  const channelsById = new Map<string, ChannelListChannelInput>()
  for (const channel of input.channels) {
    if (!channelsById.has(channel.id)) {
      channelsById.set(channel.id, channel)
    }
  }

  const threadsByChannel = new Map<string, ChannelListChannelInput[]>()
  for (const thread of input.threads ?? []) {
    const parent = channelsById.get(thread.parent_id ?? '')
    if (!parent) continue
    // It is where its channel is, and keeps it in view while it is open.
    const listed = { ...thread, category_id: parent.category_id }
    channelsById.set(thread.id, listed)
    if (activeChannelIds.has(thread.id)) activeChannelIds.add(parent.id)
    threadsByChannel.set(parent.id, [...threadsByChannel.get(parent.id) ?? [], listed])
  }

  const activeCategoryIds = new Set<string>()
  if (input.activeMainPanel.channelId) {
    const activePanelChannel = channelsById.get(input.activeMainPanel.channelId)
    if (activePanelChannel?.category_id) {
      activeCategoryIds.add(activePanelChannel.category_id)
    }
  }
  if (input.activeVoiceChannelId) {
    const activeVoiceChannel = channelsById.get(input.activeVoiceChannelId)
    if (activeVoiceChannel?.category_id) {
      activeCategoryIds.add(activeVoiceChannel.category_id)
    }
  }

  const groups = new Map<string | null, ChannelListChannelInput[]>()
  for (const channel of input.channels) {
    const key = channel.category_id ?? null
    const existing = groups.get(key)
    if (existing) {
      existing.push(channel)
    } else {
      groups.set(key, [channel])
    }
  }

  const createChannelView = (
    channel: ChannelListChannelInput,
    categoryId: string | null
  ): ChannelListViewChannel => {
    const isJoined = channel.id === input.activeVoiceChannelId
    const isActive = isJoined || isChannelActiveForPanel(channel, input.activeMainPanel)
    const unreadEligible = hasMessages(channel.type)
    const isUnread = unreadEligible && unreadChannelIdSet.has(channel.id)
    const hasMention = unreadEligible && mentionedChannelIdSet.has(channel.id)
    const isHighlighted = isUnread || hasMention
    const isVisible = isChannelVisibleForUser(channel)
    const isCategoryCollapsed = categoryId ? collapsedCategoryIdSet.has(categoryId) : false
    const isRendered = isVisible && (!isCategoryCollapsed || activeChannelIds.has(channel.id))
    const hasParticipants = voiceParticipantChannelIdSet.has(channel.id)
    const showVoiceParticipants = (channel.type === 'voice' || channel.type === 'drive')
      && hasParticipants
      && (!channel.category_id || !collapsedCategoryIdSet.has(channel.category_id) || activeChannelIds.has(channel.id))

    return {
      ...channel,
      isVisible,
      isRendered,
      isActive,
      isUnread,
      hasMention,
      showUnreadIndicator: isHighlighted,
      baseRowClass: isActive
        ? ACTIVE_CHANNEL_ROW_CLASS
        : isHighlighted
          ? UNREAD_CHANNEL_ROW_CLASS
          : mutedChannelIdSet.has(channel.id)
            ? `${DEFAULT_CHANNEL_ROW_CLASS} ${MUTED_CHANNEL_CLASS}`
            : DEFAULT_CHANNEL_ROW_CLASS,
      iconClass: isJoined ? 'text-indigo-400' : resolveChannelIconClass(channel, isActive, isHighlighted),
      showVoiceParticipants,
      threads: (threadsByChannel.get(channel.id) ?? []).map((thread) => createChannelView(thread, categoryId)).filter((thread) => thread.isRendered)
    }
  }

  const categories: ChannelListViewCategory[] = []
  for (const category of input.categories) {
    const categoryChannels = sortChannels(groups.get(category.id) || [])
    const isCollapsed = collapsedCategoryIdSet.has(category.id)
    const showChannels = !isCollapsed || activeCategoryIds.has(category.id)
    const visibleChannels = categoryChannels
      .filter((channel) => isChannelVisibleForUser(channel))
      .map((channel) => createChannelView(channel, category.id))

    categories.push({
      id: category.id,
      name: category.name,
      position: category.position,
      isCollapsed,
      showChannels,
      totalChannelCount: categoryChannels.length,
      channels: visibleChannels
    })
  }

  const uncategorizedChannels = sortChannels(groups.get(null) || [])
  const visibleUncategorizedChannels = uncategorizedChannels
    .filter((channel) => isChannelVisibleForUser(channel))
    .map((channel) => createChannelView(channel, null))

  return {
    categories,
    uncategorized: {
      showSection: !input.uncategorizedCategoryDeleted || uncategorizedChannels.length > 0,
      totalChannelCount: uncategorizedChannels.length,
      channels: visibleUncategorizedChannels
    },
    canManageChannels: input.canManageChannels === true
  }
}
