<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { Car, LocateFixed, Hash, Volume2, Settings, Link, Trash2, Plus, MicOff, Headphones, PhoneOff, Mic, Rss, MonitorUp, Camera, CameraOff, RotateCw, Folder, ChevronDown, ChevronRight, Moon, MinusCircle, Circle, EyeOff, Activity } from 'lucide-vue-next'
import AppAvatar from '../common/AppAvatar.vue'
import { useChatStore, type Channel, type PresenceStatus, type ServerRole, type User } from '../../stores/chat'
import { useWebRtcStore } from '../../stores/webrtc'
import { useDriveStore } from '../../stores/drive'
import {
  buildChannelListView,
  sortChannels,
  type ChannelListChannelInput,
  type ChannelListView,
  type ChannelListViewChannel,
  type ChannelListViewInput
} from '../../utils/channelListCore'
import { computeChannelListViewInWorker, isChannelListWorkerAvailable } from '../../utils/channelListWorkerClient'

const props = withDefaults(defineProps<{
  isAdmin: boolean
  canOpenServerSettings: boolean
  canManageChannels: boolean
  phoneLayout?: boolean
}>(), { phoneLayout: false })

type ChannelCreateType = Channel['type']

const emit = defineEmits<{
  (e: 'open-server-settings'): void
  (e: 'open-invite'): void
  (e: 'remove-server'): void
  (e: 'open-admin'): void
  (e: 'open-drive-channel', channelId: string): void
  (e: 'open-create-channel', payload: { categoryId: string | null; type?: ChannelCreateType; createCategory?: boolean }): void
}>()

const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()
const driveStore = useDriveStore()

const CallDurationLabel = defineAsyncComponent(() => import('../voice/CallDurationLabel.vue'))
const VoiceRoomAnalyticsModal = defineAsyncComponent(() => import('../voice/VoiceRoomAnalyticsModal.vue'))

const showVoiceStats = ref(false)
const showRoomAnalytics = ref(false)
const voiceStatsContainerRef = ref<HTMLElement | null>(null)

const openRoomAnalytics = () => {
  showVoiceStats.value = false
  showRoomAnalytics.value = true
  webrtcStore.requestRoomAnalytics()
}

const contextMenuVisible = ref(false)
const contextMenuX = ref(0)
const contextMenuY = ref(0)
const contextMenuChannel = ref<Channel | null>(null)
const contextMenuCategoryId = ref<string | null>(null)
const contextMenuUncategorized = ref(false)
const draggedCategoryId = ref<string | null>(null)
const dragOverCategoryTargetId = ref<string | null>(null)
const draggedChannelId = ref<string | null>(null)
const dragOverChannelId = ref<string | null>(null)
const dragOverCategoryId = ref<string | null>(null)
const dragOverUncategorized = ref(false)
const collapsedCategoryIds = ref<string[]>([])
const userStatusMenuVisible = ref(false)
const userStatusMenuX = ref(0)
const userStatusMenuY = ref(0)
const userStatusMenuRef = ref<HTMLElement | null>(null)
const voiceMemberMenuVisible = ref(false)
const voiceMemberMenuX = ref(0)
const voiceMemberMenuY = ref(0)
const voiceMemberMenuRef = ref<HTMLElement | null>(null)
const voiceMemberMenuUser = ref<User | null>(null)

const USER_STATUS_MENU_MARGIN = 8

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

const updateUserStatusMenuPosition = () => {
  if (!userStatusMenuVisible.value || !userStatusMenuRef.value || typeof window === 'undefined') {
    return
  }

  const menuRect = userStatusMenuRef.value.getBoundingClientRect()
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight

  const maxX = Math.max(USER_STATUS_MENU_MARGIN, viewportWidth - menuRect.width - USER_STATUS_MENU_MARGIN)
  const maxY = Math.max(USER_STATUS_MENU_MARGIN, viewportHeight - menuRect.height - USER_STATUS_MENU_MARGIN)

  userStatusMenuX.value = clamp(userStatusMenuX.value, USER_STATUS_MENU_MARGIN, maxX)
  userStatusMenuY.value = clamp(userStatusMenuY.value, USER_STATUS_MENU_MARGIN, maxY)
}

const updateVoiceMemberMenuPosition = () => {
  if (!voiceMemberMenuVisible.value || !voiceMemberMenuRef.value || typeof window === 'undefined') {
    return
  }

  const menuRect = voiceMemberMenuRef.value.getBoundingClientRect()
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const maxX = Math.max(USER_STATUS_MENU_MARGIN, viewportWidth - menuRect.width - USER_STATUS_MENU_MARGIN)
  const maxY = Math.max(USER_STATUS_MENU_MARGIN, viewportHeight - menuRect.height - USER_STATUS_MENU_MARGIN)

  voiceMemberMenuX.value = clamp(voiceMemberMenuX.value, USER_STATUS_MENU_MARGIN, maxX)
  voiceMemberMenuY.value = clamp(voiceMemberMenuY.value, USER_STATUS_MENU_MARGIN, maxY)
}

const COLLAPSED_CATEGORY_STORAGE_KEY = 'roguecord:collapsed-categories'

const getCategoryStorageKey = (serverId: string) => `${COLLAPSED_CATEGORY_STORAGE_KEY}:${serverId}`

const loadCollapsedCategories = (serverId: string | null | undefined) => {
  if (!serverId || typeof window === 'undefined') {
    collapsedCategoryIds.value = []
    return
  }

  try {
    const storedValue = window.localStorage.getItem(getCategoryStorageKey(serverId))
    if (!storedValue) {
      collapsedCategoryIds.value = []
      return
    }

    const parsedValue = JSON.parse(storedValue)
    collapsedCategoryIds.value = Array.isArray(parsedValue)
      ? parsedValue.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    collapsedCategoryIds.value = []
  }
}

const persistCollapsedCategories = (serverId: string | null | undefined, categoryIds: string[]) => {
  if (!serverId || typeof window === 'undefined') {
    return
  }

  if (categoryIds.length === 0) {
    window.localStorage.removeItem(getCategoryStorageKey(serverId))
    return
  }

  window.localStorage.setItem(getCategoryStorageKey(serverId), JSON.stringify(categoryIds))
}

const isCategoryCollapsed = (categoryId: string) => collapsedCategoryIds.value.includes(categoryId)

const toggleCategoryCollapsed = (categoryId: string) => {
  const activeServerId = chatStore.activeConnectionId
  const nextCollapsedCategoryIds = isCategoryCollapsed(categoryId)
    ? collapsedCategoryIds.value.filter((id) => id !== categoryId)
    : [...collapsedCategoryIds.value, categoryId]

  collapsedCategoryIds.value = nextCollapsedCategoryIds
  persistCollapsedCategories(activeServerId, nextCollapsedCategoryIds)
}

type ChannelPermissionFields = {
  allowed_role_ids?: unknown
  required_permissions?: unknown
}

const readChannelStringList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const entries = value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  return entries.length > 0 ? entries : undefined
}

const toChannelListChannel = (channel: Channel): ChannelListChannelInput => {
  const channelWithPermissions = channel as Channel & ChannelPermissionFields
  const allowedRoleIds = readChannelStringList(channelWithPermissions.allowed_role_ids)
  const requiredPermissions = readChannelStringList(channelWithPermissions.required_permissions)
  return {
    id: channel.id,
    category_id: channel.category_id ?? null,
    name: channel.name,
    type: channel.type,
    position: Number.isFinite(channel.position) ? channel.position : 0,
    feed_url: channel.feed_url ?? null,
    ...(allowedRoleIds ? { allowed_role_ids: allowedRoleIds } : {}),
    ...(requiredPermissions ? { required_permissions: requiredPermissions } : {})
  }
}

const voiceParticipantChannelIds = computed<string[]>(() => {
  const channelIds: string[] = []
  for (const [channelId, participants] of webrtcStore.channelParticipants.entries()) {
    if (Array.isArray(participants) && participants.length > 0) {
      channelIds.push(channelId)
    }
  }
  return channelIds.sort()
})

const channelListViewInput = computed<ChannelListViewInput>(() => {
  const currentUser = chatStore.currentUser
  const currentUserRoles = currentUser ? chatStore.resolveUserServerRoles(currentUser) : []

  return {
    categories: chatStore.activeServerCategories.map((category) => ({
      id: category.id,
      name: category.name,
      position: category.position
    })),
    channels: chatStore.activeServerChannels.map(toChannelListChannel),
    roles: chatStore.serverRoles.map((role: ServerRole) => ({
      id: role.id,
      key: role.key,
      name: role.name,
      permissions: [...role.permissions],
      position: role.position,
      isDefault: role.isDefault
    })),
    userRoleIds: currentUserRoles.map((role) => role.id),
    userRoleKeys: currentUserRoles.map((role) => role.key),
    userPermissions: [...chatStore.currentUserPermissions],
    isAdmin: chatStore.currentUserIsAdmin,
    canManageChannels: props.canManageChannels,
    collapsedCategoryIds: [...collapsedCategoryIds.value],
    unreadChannelIds: Array.from(chatStore.unreadChannelIds),
    mentionedChannelIds: [],
    activeMainPanel: {
      type: chatStore.activeMainPanel.type,
      channelId: chatStore.activeMainPanel.channelId
    },
    activeVoiceChannelId: webrtcStore.activeVoiceChannelId,
    voiceParticipantChannelIds: voiceParticipantChannelIds.value,
    uncategorizedCategoryDeleted: chatStore.uncategorizedCategoryDeleted,
    connectionId: chatStore.activeConnectionId
  }
})

const syncChannelListView = computed<ChannelListView>(() => buildChannelListView(channelListViewInput.value))
type WorkerChannelListState = {
  generation: number
  connectionId: string | null
  view: ChannelListView
}
const workerChannelListView = shallowRef<WorkerChannelListState | null>(null)
const isWorkerChannelListAvailable = ref(isChannelListWorkerAvailable())
const channelListWorkerRequestGeneration = ref(0)
let isChannelListSidebarUnmounted = false
let workerChannelListConnectionId: string | null = null

watch(
  channelListViewInput,
  (input) => {
    const requestGeneration = ++channelListWorkerRequestGeneration.value
    const connectionId = input.connectionId ?? null
    if (workerChannelListConnectionId !== connectionId) {
      workerChannelListConnectionId = connectionId
      workerChannelListView.value = null
    }
    if (!isWorkerChannelListAvailable.value) {
      return
    }
    void computeChannelListViewInWorker(input)
      .then((view) => {
        if (isChannelListSidebarUnmounted || requestGeneration !== channelListWorkerRequestGeneration.value) {
          return
        }
        workerChannelListView.value = {
          generation: requestGeneration,
          connectionId,
          view
        }
      })
      .catch(() => {
        if (isChannelListSidebarUnmounted || requestGeneration !== channelListWorkerRequestGeneration.value) {
          return
        }
        isWorkerChannelListAvailable.value = false
        workerChannelListView.value = null
      })
  },
  { immediate: true }
)

const channelListView = computed<ChannelListView>(() => {
  const currentConnectionId = chatStore.activeConnectionId ?? null
  const workerState = workerChannelListView.value
  if (
    isWorkerChannelListAvailable.value
    && workerState
    && workerState.generation === channelListWorkerRequestGeneration.value
    && workerState.connectionId === currentConnectionId
  ) {
    return workerState.view
  }
  return syncChannelListView.value
})

const getCategoryChannelCount = (categoryId: string | null) => {
  if (!categoryId) {
    return channelListView.value.uncategorized.totalChannelCount
  }
  return channelListView.value.categories.find((category) => category.id === categoryId)?.totalChannelCount ?? 0
}

const resetDragState = () => {
  draggedChannelId.value = null
  dragOverChannelId.value = null
  dragOverCategoryId.value = null
  dragOverUncategorized.value = false
  draggedCategoryId.value = null
  dragOverCategoryTargetId.value = null
}

const sortCategories = () => {
  return [...chatStore.activeServerCategories].sort((a, b) => {
    if (a.position !== b.position) {
      return a.position - b.position
    }
    return a.name.localeCompare(b.name)
  })
}

const startMove = (event: DragEvent, id: string) => {
  resetDragState()
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-roguecord-move', id)
}

const handleDragStart = (event: DragEvent, channel: Channel) => {
  if (!props.canManageChannels) return
  startMove(event, channel.id)
  draggedChannelId.value = channel.id
  dragOverChannelId.value = channel.id
  dragOverCategoryId.value = channel.category_id ?? null
  dragOverUncategorized.value = channel.category_id == null
}

const handleDragOver = (event: DragEvent, channel: Channel) => {
  if (!props.canManageChannels || !draggedChannelId.value || draggedChannelId.value === channel.id) return
  event.preventDefault()
  event.stopPropagation()
  dragOverCategoryId.value = null
  dragOverUncategorized.value = false
  dragOverChannelId.value = channel.id
}

const buildReorderPayload = (sourceChannel: Channel, targetCategoryId: string | null, targetIndex?: number) => {
  const sourceCategoryId = sourceChannel.category_id ?? null
  const sourceGroup = sortChannels(chatStore.activeServerChannels.filter((channel) => (channel.category_id ?? null) === sourceCategoryId))
  const targetGroupBase = sourceCategoryId === targetCategoryId
    ? sourceGroup
    : sortChannels(chatStore.activeServerChannels.filter((channel) => (channel.category_id ?? null) === targetCategoryId))

  const nextSourceGroup = sourceGroup.filter((channel) => channel.id !== sourceChannel.id)
  const nextTargetGroup = targetGroupBase.filter((channel) => channel.id !== sourceChannel.id)
  const insertAt = typeof targetIndex === 'number'
    ? Math.max(0, Math.min(targetIndex, nextTargetGroup.length))
    : nextTargetGroup.length

  nextTargetGroup.splice(insertAt, 0, { ...sourceChannel, category_id: targetCategoryId })

  const updates: Array<{ id: string; category_id: string | null; position: number }> = []

  nextSourceGroup.forEach((channel, index) => {
    updates.push({ id: channel.id, category_id: sourceCategoryId, position: index })
  })

  nextTargetGroup.forEach((channel, index) => {
    updates.push({ id: channel.id, category_id: targetCategoryId, position: index })
  })

  return Array.from(new Map(updates.map((update) => [update.id, update])).values())
}

const handleDrop = (targetChannel: Channel) => {
  if (!props.canManageChannels || !draggedChannelId.value || draggedChannelId.value === targetChannel.id) {
    resetDragState()
    return
  }

  const sourceChannel = chatStore.activeServerChannels.find((channel) => channel.id === draggedChannelId.value)
  if (!sourceChannel) {
    resetDragState()
    return
  }

  const targetCategoryId = targetChannel.category_id ?? null
  const targetGroup = sortChannels(chatStore.activeServerChannels.filter((channel) => (channel.category_id ?? null) === targetCategoryId))
  const targetIndex = targetGroup.findIndex((channel) => channel.id === targetChannel.id)

  if (targetIndex === -1) {
    resetDragState()
    return
  }

  const updates = buildReorderPayload(sourceChannel, targetCategoryId, targetIndex)
  chatStore.reorderChannels(updates)
  resetDragState()
}

const handleCategoryDragOver = (event: DragEvent, categoryId: string | null) => {
  if (!props.canManageChannels || !draggedChannelId.value) return
  event.preventDefault()
  event.stopPropagation()
  dragOverChannelId.value = null
  dragOverCategoryId.value = categoryId
  dragOverUncategorized.value = categoryId === null
}

const handleCategoryHeaderDrop = (event: DragEvent, categoryId: string) => {
  if (draggedChannelId.value) {
    event.preventDefault()
    event.stopPropagation()
    handleCategoryDrop(categoryId)
    return
  }

  if (!props.canManageChannels || !draggedCategoryId.value || draggedCategoryId.value === categoryId) {
    resetDragState()
    return
  }

  const sortedCategories = sortCategories()
  const sourceIndex = sortedCategories.findIndex((category) => category.id === draggedCategoryId.value)
  const targetIndex = sortedCategories.findIndex((category) => category.id === categoryId)

  if (sourceIndex === -1 || targetIndex === -1) {
    resetDragState()
    return
  }

  const [movedCategory] = sortedCategories.splice(sourceIndex, 1)
  sortedCategories.splice(targetIndex, 0, movedCategory)

  chatStore.reorderCategories(sortedCategories.map((category, index) => ({
    id: category.id,
    position: index
  })))

  resetDragState()
}

const handleCategoryDrop = (categoryId: string | null) => {
  if (!props.canManageChannels || !draggedChannelId.value) {
    resetDragState()
    return
  }

  const sourceChannel = chatStore.activeServerChannels.find((channel) => channel.id === draggedChannelId.value)
  if (!sourceChannel) {
    resetDragState()
    return
  }

  chatStore.reorderChannels(buildReorderPayload(sourceChannel, categoryId))
  resetDragState()
}

const handleDragEnd = () => {
  resetDragState()
}

const handleCategoryHeaderDragStart = (event: DragEvent, categoryId: string) => {
  if (!props.canManageChannels) return
  startMove(event, categoryId)
  draggedCategoryId.value = categoryId
  dragOverCategoryTargetId.value = categoryId
}

const handleCategoryHeaderDragOver = (event: DragEvent, categoryId: string) => {
  if (!props.canManageChannels || !draggedCategoryId.value || draggedCategoryId.value === categoryId) return
  event.preventDefault()
  event.stopPropagation()
  dragOverCategoryTargetId.value = categoryId
}

const isDragTarget = (channelId: string) => dragOverChannelId.value === channelId

const channelRowClass = (channel: ChannelListViewChannel) => {
  return [
    channel.baseRowClass,
    props.canManageChannels ? 'admin-draggable-channel' : '',
    draggedChannelId.value === channel.id ? 'opacity-60' : '',
    isDragTarget(channel.id) ? 'ring-1 ring-indigo-400/70 bg-zinc-900/90' : ''
  ]
}

watch(() => chatStore.activeConnectionId, () => {
  resetDragState()
})

watch(() => chatStore.activeConnectionId, (serverId) => {
  loadCollapsedCategories(serverId)
}, { immediate: true })

watch(() => chatStore.activeServerCategories, (categories) => {
  // Empty while another server loads: that says nothing about which categories exist.
  if (!categories.length) return
  const validCategoryIds = new Set(categories.map((category) => category.id))
  const nextCollapsedCategoryIds = collapsedCategoryIds.value.filter((categoryId) => validCategoryIds.has(categoryId))

  if (nextCollapsedCategoryIds.length === collapsedCategoryIds.value.length) {
    return
  }

  collapsedCategoryIds.value = nextCollapsedCategoryIds
  persistCollapsedCategories(chatStore.activeConnectionId, nextCollapsedCategoryIds)
}, { deep: true })

const formattedBandwidth = computed(() => {
  const bandwidthKbps = webrtcStore.bandwidth
  if (bandwidthKbps > 1000) {
    return `${(bandwidthKbps / 1000).toFixed(2)} Mbps`
  }
  return `${bandwidthKbps} kbps`
})

const activeServer = computed(() => {
  if (chatStore.server?.title) {
    return { name: chatStore.server.title }
  }
  if (chatStore.activeConnectionId) {
    const connection = chatStore.savedConnections.find((c) => c.id === chatStore.activeConnectionId)
    if (connection) {
      return { name: connection.name }
    }
  }
  return { name: 'RougeCord Server' }
})

const userPanelName = computed(() => chatStore.currentUser?.username || chatStore.localUsername || 'Not connected')
const hasCurrentUser = computed(() => !!chatStore.currentUser)
const userPanelAvatarUrl = computed(() => chatStore.currentUser?.avatar_url || chatStore.getLocalAvatar())
const currentPresenceStatus = computed<PresenceStatus>(() => chatStore.getUserPresenceStatus(chatStore.currentUser))

const PRESENCE_OPTIONS: Array<{ value: PresenceStatus; label: string; icon: typeof Circle }> = [
  { value: 'online', label: 'Online', icon: Circle },
  { value: 'idle', label: 'Idle', icon: Moon },
  { value: 'dnd', label: 'Do Not Disturb', icon: MinusCircle },
  { value: 'invisible', label: 'Invisible', icon: EyeOff }
]

const getPresenceStatusColorClass = (status: PresenceStatus) => {
  switch (status) {
    case 'idle':
      return 'bg-amber-400'
    case 'dnd':
      return 'bg-red-500'
    case 'invisible':
      return 'bg-zinc-600'
    default:
      return 'bg-green-500'
  }
}

const getPresenceStatusLabel = (status: PresenceStatus) => {
  switch (status) {
    case 'idle':
      return 'Idle'
    case 'dnd':
      return 'DND'
    case 'invisible':
      return 'Offline'
    default:
      return 'Online'
  }
}

const getUserPresenceStatus = (user: User | null | undefined) => chatStore.getUserPresenceStatus(user)

const getVoiceParticipantUser = (participant: User) => {
  return chatStore.users.find((user) => user.id === participant.id) || participant
}

const isVoiceParticipantInActiveChannel = (userId: string) => {
  const activeVoiceChannelId = webrtcStore.activeVoiceChannelId
  if (!activeVoiceChannelId) return false
  return webrtcStore.channelParticipants.get(activeVoiceChannelId)?.some((participant) => participant.id === userId) === true
}

const canOpenVoiceMemberMenu = (participant: User) => {
  return participant.id !== chatStore.currentUser?.id && isVoiceParticipantInActiveChannel(participant.id)
}

const closeVoiceMemberMenu = () => {
  voiceMemberMenuVisible.value = false
  voiceMemberMenuUser.value = null
}

const openVoiceMemberMenu = (event: MouseEvent, participant: User, channel: Channel) => {
  if (channel.id !== webrtcStore.activeVoiceChannelId || !canOpenVoiceMemberMenu(participant)) {
    closeVoiceMemberMenu()
    return
  }

  event.preventDefault()
  event.stopPropagation()
  contextMenuVisible.value = false
  userStatusMenuVisible.value = false
  voiceMemberMenuUser.value = getVoiceParticipantUser(participant)
  voiceMemberMenuX.value = event.clientX
  voiceMemberMenuY.value = event.clientY
  voiceMemberMenuVisible.value = true

  nextTick(updateVoiceMemberMenuPosition)
}

const selectedVoiceMemberVolumePercent = computed(() => {
  const userId = voiceMemberMenuUser.value?.id
  if (!userId) return 100
  return Math.round(webrtcStore.getVoiceParticipantVolume(userId) * 100)
})

const selectedVoiceMemberMuted = computed(() => {
  const userId = voiceMemberMenuUser.value?.id
  return userId ? webrtcStore.isVoiceParticipantMuted(userId) : false
})

const setSelectedVoiceMemberVolume = (event: Event) => {
  const userId = voiceMemberMenuUser.value?.id
  if (!userId) return
  const target = event.target as HTMLInputElement
  webrtcStore.setVoiceParticipantVolume(userId, Number(target.value) / 100)
}

const toggleSelectedVoiceMemberMuted = () => {
  const userId = voiceMemberMenuUser.value?.id
  if (!userId) return
  webrtcStore.setVoiceParticipantMuted(userId, !webrtcStore.isVoiceParticipantMuted(userId))
}

const openUserStatusMenu = (event: MouseEvent) => {
  if (!hasCurrentUser.value) {
    return
  }

  event.preventDefault()
  event.stopPropagation()
  userStatusMenuX.value = event.clientX
  userStatusMenuY.value = event.clientY
  contextMenuVisible.value = false
  userStatusMenuVisible.value = true

  nextTick(() => {
    const menuElement = userStatusMenuRef.value
    if (!menuElement || typeof window === 'undefined') {
      return
    }

    const menuRect = menuElement.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight

    const preferredX = event.clientX
    const preferredY = event.clientY
    const flippedX = event.clientX - menuRect.width
    const flippedY = event.clientY - menuRect.height

    userStatusMenuX.value = clamp(
      preferredX + menuRect.width + USER_STATUS_MENU_MARGIN <= viewportWidth ? preferredX : flippedX,
      USER_STATUS_MENU_MARGIN,
      Math.max(USER_STATUS_MENU_MARGIN, viewportWidth - menuRect.width - USER_STATUS_MENU_MARGIN)
    )

    userStatusMenuY.value = clamp(
      preferredY + menuRect.height + USER_STATUS_MENU_MARGIN <= viewportHeight ? preferredY : flippedY,
      USER_STATUS_MENU_MARGIN,
      Math.max(USER_STATUS_MENU_MARGIN, viewportHeight - menuRect.height - USER_STATUS_MENU_MARGIN)
    )
  })
}

const closeUserStatusMenu = () => {
  userStatusMenuVisible.value = false
}

const selectPresenceStatus = (status: PresenceStatus) => {
  chatStore.setPresenceStatus(status)
  closeUserStatusMenu()
}

const handleClickOutside = (event: MouseEvent) => {
  if (showVoiceStats.value && voiceStatsContainerRef.value && !voiceStatsContainerRef.value.contains(event.target as Node)) {
    showVoiceStats.value = false
  }

  if (contextMenuVisible.value) {
    const target = event.target as HTMLElement | null
    if (!target?.closest('.channel-context-menu')) {
      contextMenuVisible.value = false
      contextMenuChannel.value = null
      contextMenuCategoryId.value = null
    }
  }

  if (userStatusMenuVisible.value) {
    const target = event.target as HTMLElement | null
    if (!target?.closest('.user-status-context-menu')) {
      closeUserStatusMenu()
    }
  }

  if (voiceMemberMenuVisible.value) {
    const target = event.target as HTMLElement | null
    if (!target?.closest('.voice-member-context-menu')) {
      closeVoiceMemberMenu()
    }
  }
}

watch(() => webrtcStore.activeVoiceChannelId, (newVal) => {
  if (!newVal) {
    showVoiceStats.value = false
    showRoomAnalytics.value = false
  }
  closeVoiceMemberMenu()
})

onMounted(() => {
  document.addEventListener('click', handleClickOutside)
  window.addEventListener('resize', updateUserStatusMenuPosition)
  window.addEventListener('resize', updateVoiceMemberMenuPosition)
})

onUnmounted(() => {
  isChannelListSidebarUnmounted = true
  channelListWorkerRequestGeneration.value += 1
  workerChannelListView.value = null
  document.removeEventListener('click', handleClickOutside)
  window.removeEventListener('resize', updateUserStatusMenuPosition)
  window.removeEventListener('resize', updateVoiceMemberMenuPosition)
})

const handleChannelClick = (channel: Channel) => {
  if (channel.type === 'text' || channel.type === 'rss' || channel.type === 'folder') {
    chatStore.setActiveChannel(channel.id)
  } else if (channel.type === 'voice' || channel.type === 'drive') {
    chatStore.setActiveVoicePanel(channel.id)
    webrtcStore.joinVoiceChannel(channel.id)
    if (channel.type === 'drive') {
      emit('open-drive-channel', channel.id)
    }
  }
}

const openChannelListContextMenu = (event: MouseEvent) => {
  if (!props.canManageChannels) return

  event.preventDefault()
  contextMenuX.value = event.clientX
  contextMenuY.value = event.clientY
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuVisible.value = true
}

const openChannelContextMenu = (event: MouseEvent, channel: Channel) => {
  if (!props.canManageChannels) return

  event.preventDefault()
  contextMenuX.value = event.clientX
  contextMenuY.value = event.clientY
  contextMenuChannel.value = channel
  contextMenuCategoryId.value = null
  contextMenuVisible.value = true
}

const openCategoryContextMenu = (event: MouseEvent, categoryId: string) => {
  if (!props.canManageChannels) return

  event.preventDefault()
  contextMenuX.value = event.clientX
  contextMenuY.value = event.clientY
  contextMenuChannel.value = null
  contextMenuUncategorized.value = false
  contextMenuCategoryId.value = categoryId
  contextMenuVisible.value = true
}

const openUncategorizedContextMenu = (event: MouseEvent) => {
  if (!props.canManageChannels) return

  event.preventDefault()
  contextMenuX.value = event.clientX
  contextMenuY.value = event.clientY
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuUncategorized.value = true
  contextMenuVisible.value = true
}

const canDeleteCategoryFromContextMenu = computed(() => {
  if (contextMenuChannel.value) {
    return false
  }

  if (contextMenuCategoryId.value) {
    return getCategoryChannelCount(contextMenuCategoryId.value) === 0
  }

  if (contextMenuUncategorized.value) {
    return channelListView.value.uncategorized.totalChannelCount === 0
  }

  return false
})

const shouldShowContextMenuDivider = computed(() => !!contextMenuChannel.value || canDeleteCategoryFromContextMenu.value)

const deleteChannelFromContextMenu = () => {
  if (!props.canManageChannels || !contextMenuChannel.value) return

  const channelToDelete = contextMenuChannel.value
  if (!confirm(`Delete #${channelToDelete.name}? This cannot be undone.`)) {
    return
  }

  contextMenuVisible.value = false
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuUncategorized.value = false
  chatStore.deleteChannel(channelToDelete.id)
}

const deleteCategoryFromContextMenu = () => {
  if (!props.canManageChannels) return

  const categoryId = contextMenuCategoryId.value
  const isUncategorized = contextMenuUncategorized.value
  const categoryName = isUncategorized
    ? 'Channels'
    : chatStore.activeServerCategories.find((entry) => entry.id === categoryId)?.name

  if (!isUncategorized && (!categoryId || !categoryName)) return

  const categoryChannelCount = getCategoryChannelCount(isUncategorized ? null : categoryId as string)

  if (categoryChannelCount > 0) {
    contextMenuVisible.value = false
    contextMenuCategoryId.value = null
    contextMenuUncategorized.value = false
    return
  }

  if (!confirm(`Delete category ${categoryName}? This cannot be undone.`)) {
    return
  }

  contextMenuVisible.value = false
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuUncategorized.value = false

  if (isUncategorized) {
    chatStore.deleteUncategorizedCategory()
    return
  }

  chatStore.deleteCategory(categoryId as string)
}

const openCreateChannelFromContextMenu = (type: ChannelCreateType) => {
  if (!props.canManageChannels) return

  contextMenuVisible.value = false
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuUncategorized.value = false
  emit('open-create-channel', { categoryId: null, type })
}

const openCreateCategoryFromContextMenu = () => {
  if (!props.canManageChannels) return

  contextMenuVisible.value = false
  contextMenuChannel.value = null
  contextMenuCategoryId.value = null
  contextMenuUncategorized.value = false
  emit('open-create-channel', { categoryId: null, createCategory: true })
}

const isVoiceUserSpeaking = (userId: string) => webrtcStore.isUserSpeaking(userId)
const isUserScreenSharing = (userId: string) => webrtcStore.userScreenStreams.has(userId)
const isUserCameraSharing = (userId: string) => webrtcStore.userCameraStreams.has(userId)
</script>

<template>
  <aside class="bg-zinc-950 flex flex-col min-h-0" :class="phoneLayout ? 'phone-layout flex-1 min-w-0 w-auto' : 'w-60 shrink-0'">
    <slot v-if="$slots.default" />
    <template v-else-if="chatStore.activeConnectionId">
      <header class="h-14 px-4 flex items-center justify-between border-b border-white/5 hover:bg-zinc-900/80 cursor-pointer transition-colors shrink-0">
        <h1 class="min-w-0 font-bold text-white truncate drop-shadow-xs">{{ activeServer.name }}</h1>
        <div class="flex items-center gap-2 shrink-0">
          <button v-if="canOpenServerSettings" class="text-zinc-400 hover:text-white transition-colors" title="Server Settings" @click.stop="emit('open-server-settings')">
            <Settings class="w-4 h-4" />
          </button>
          <button class="text-zinc-400 hover:text-white transition-colors" title="Invite People" @click.stop="emit('open-invite')">
            <Link class="w-4 h-4" />
          </button>
          <button class="text-zinc-500 hover:text-red-400 transition-colors" title="Remove Server" @click.stop="emit('remove-server')">
            <Trash2 class="w-4 h-4" />
          </button>
        </div>
      </header>

      <div class="channel-scroll min-h-0 flex-1 overflow-auto p-3 space-y-1 custom-scrollbar" @contextmenu.prevent="openChannelListContextMenu">
        <div
          v-for="category in channelListView.categories"
          :key="category.id"
          class="mb-4 rounded-lg transition-colors"
          :class="[(dragOverCategoryId === category.id ? 'bg-zinc-900/50 ring-1 ring-indigo-400/60' : ''), (dragOverCategoryTargetId === category.id ? 'ring-1 ring-amber-400/70' : '')]"
          @dragover="handleCategoryDragOver($event, category.id)"
          @dragenter.prevent="handleCategoryDragOver($event, category.id)"
          @drop.prevent="handleCategoryDrop(category.id)"
        >
          <div class="pt-2 pb-1.5 px-2 flex items-center justify-between group cursor-pointer"
            :draggable="canManageChannels"
            @click="toggleCategoryCollapsed(category.id)"
            @dragstart="handleCategoryHeaderDragStart($event, category.id)"
            @dragover="draggedChannelId ? handleCategoryDragOver($event, category.id) : handleCategoryHeaderDragOver($event, category.id)"
            @dragenter.prevent="draggedChannelId ? handleCategoryDragOver($event, category.id) : handleCategoryHeaderDragOver($event, category.id)"
            @drop.stop.prevent="handleCategoryHeaderDrop($event, category.id)"
            @dragend="handleDragEnd"
            @contextmenu.stop.prevent="openCategoryContextMenu($event, category.id)">
            <div class="flex items-center text-xs font-bold text-zinc-500 group-hover:text-zinc-300 uppercase tracking-widest transition-colors">
              <ChevronDown v-if="!category.isCollapsed" class="w-3 h-3 mr-1" />
              <ChevronRight v-else class="w-3 h-3 mr-1" />
              {{ category.name }}
            </div>
            <button v-if="canManageChannels" class="text-zinc-500 hover:text-zinc-300 opacity-0 group-hover:opacity-100 transition-all font-bold" @click.stop="emit('open-create-channel', { categoryId: category.id })">
              <Plus class="w-3.5 h-3.5" />
            </button>
          </div>

          <template v-if="category.showChannels">
            <div v-for="channel in category.channels" :key="channel.id">
            <div
              v-if="channel.isRendered"
              class="relative flex items-center px-2 py-1.5 rounded-lg cursor-pointer group mb-[2px] transition-colors"
              :class="channelRowClass(channel)"
              :draggable="canManageChannels"
              @click="handleChannelClick(channel)"
              @dragstart="handleDragStart($event, channel)"
              @dragover="handleDragOver($event, channel)"
              @drop.stop.prevent="handleDrop(channel)"
              @dragend="handleDragEnd"
              @contextmenu.stop.prevent="openChannelContextMenu($event, channel)"
            >
              <div v-if="channel.showUnreadIndicator" class="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-white"></div>
              <Hash v-if="channel.type === 'text'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Rss v-else-if="channel.type === 'rss'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Folder v-else-if="channel.type === 'folder'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Car v-else-if="channel.type === 'drive'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" title="Drive Together" />
              <Volume2 v-else class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <span class="truncate font-medium">{{ channel.name }}</span>
              <CallDurationLabel
                v-if="(channel.type === 'voice' || channel.type === 'drive') && webrtcStore.getCallStartedAt(channel.id)"
                :channel-id="channel.id"
                class="ml-auto pl-2 shrink-0 text-[11px]"
              />
            </div>

              <div v-if="channel.showVoiceParticipants" class="pl-8 pr-2 pb-2 pt-1 space-y-1">
              <div
                v-for="participant in webrtcStore.channelParticipants.get(channel.id)"
                :key="participant.id"
                class="flex items-center text-zinc-300 text-[13px] hover:text-white cursor-pointer transition-colors px-1 py-0.5 rounded-md hover:bg-zinc-900/50"
                @contextmenu.stop="openVoiceMemberMenu($event, participant, channel)"
              >
                <AppAvatar
                  :src="getVoiceParticipantUser(participant).avatar_url"
                  :fallback="getVoiceParticipantUser(participant).username"
                  wrapper-class="relative w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-400 mr-2 flex items-center justify-center text-[10px] font-bold overflow-visible"
                  image-class="w-full h-full object-cover rounded-full"
                  :class="isVoiceUserSpeaking(participant.id) ? 'ring-2 ring-green-500 ring-offset-1 ring-offset-zinc-950' : ''"
                >
                  <div v-if="channel.type !== 'voice'" class="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border border-zinc-950" :class="getPresenceStatusColorClass(getUserPresenceStatus(getVoiceParticipantUser(participant)))"></div>
                </AppAvatar>
                <span class="truncate flex-1 font-medium">{{ getVoiceParticipantUser(participant).username }}</span>
                <span v-if="channel.type === 'drive' && driveStore.getSpeedLabel(participant.id, channel.id)" class="shrink-0 text-[10px] tabular-nums text-indigo-300" title="Current GPS speed (approximate)">{{ driveStore.getSpeedLabel(participant.id, channel.id) }}</span>
                <div class="flex items-center gap-1 ml-2">
                  <MicOff v-if="participant.isMuted || participant.isDeafened" class="w-3 h-3 text-red-400" />
                  <MonitorUp v-if="isUserScreenSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Screen sharing" />
                  <Camera v-if="isUserCameraSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Camera sharing" />
                  <div v-if="participant.isDeafened" class="relative flex items-center justify-center">
                    <Headphones class="w-3 h-3 text-red-400" />
                    <div class="absolute w-3.5 h-[1.5px] bg-red-400 rotate-45 rounded-full"></div>
                  </div>
                </div>
              </div>
            </div>
            </div>
          </template>
        </div>

        <div
          v-if="channelListView.uncategorized.showSection || draggedChannelId"
          class="mb-4 rounded-lg transition-colors"
          :class="dragOverUncategorized ? 'bg-zinc-900/50 ring-1 ring-indigo-400/60' : ''"
          @dragover="handleCategoryDragOver($event, null)"
          @dragenter.prevent="handleCategoryDragOver($event, null)"
          @drop.prevent="handleCategoryDrop(null)"
        >
          <div class="pt-2 pb-1.5 px-2 flex items-center justify-between group cursor-pointer" @contextmenu.stop.prevent="openUncategorizedContextMenu">
            <div class="text-xs font-bold text-zinc-500 group-hover:text-zinc-300 uppercase tracking-widest transition-colors">Channels</div>
            <button v-if="canManageChannels" class="text-zinc-500 hover:text-zinc-300 opacity-0 group-hover:opacity-100 transition-all font-bold" @click.stop="emit('open-create-channel', { categoryId: null })">
              <Plus class="w-3.5 h-3.5" />
            </button>
          </div>

          <div v-for="channel in channelListView.uncategorized.channels" :key="channel.id">
            <div
              class="relative flex items-center px-2 py-1.5 rounded-lg cursor-pointer group mb-[2px] transition-colors"
              :class="channelRowClass(channel)"
              :draggable="canManageChannels"
              @click="handleChannelClick(channel)"
              @dragstart="handleDragStart($event, channel)"
              @dragover="handleDragOver($event, channel)"
              @drop.stop.prevent="handleDrop(channel)"
              @dragend="handleDragEnd"
              @contextmenu.stop.prevent="openChannelContextMenu($event, channel)"
            >
              <div v-if="channel.showUnreadIndicator" class="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-white"></div>
              <Hash v-if="channel.type === 'text'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Rss v-else-if="channel.type === 'rss'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Folder v-else-if="channel.type === 'folder'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <Car v-else-if="channel.type === 'drive'" class="w-5 h-5 mr-1.5" :class="channel.iconClass" title="Drive Together" />
              <Volume2 v-else class="w-5 h-5 mr-1.5" :class="channel.iconClass" />
              <span class="truncate font-medium">{{ channel.name }}</span>
              <CallDurationLabel
                v-if="(channel.type === 'voice' || channel.type === 'drive') && webrtcStore.getCallStartedAt(channel.id)"
                :channel-id="channel.id"
                class="ml-auto pl-2 shrink-0 text-[11px]"
              />
            </div>

            <div v-if="channel.showVoiceParticipants" class="pl-8 pr-2 pb-2 pt-1 space-y-1">
              <div
                v-for="participant in webrtcStore.channelParticipants.get(channel.id)"
                :key="participant.id"
                class="flex items-center text-zinc-300 text-[13px] hover:text-white cursor-pointer transition-colors px-1 py-0.5 rounded-md hover:bg-zinc-900/50"
                @contextmenu.stop="openVoiceMemberMenu($event, participant, channel)"
              >
                <AppAvatar
                  :src="getVoiceParticipantUser(participant).avatar_url"
                  :fallback="getVoiceParticipantUser(participant).username"
                  wrapper-class="relative w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-400 mr-2 flex items-center justify-center text-[10px] font-bold overflow-visible"
                  image-class="w-full h-full object-cover rounded-full"
                  :class="isVoiceUserSpeaking(participant.id) ? 'ring-2 ring-green-500 ring-offset-1 ring-offset-zinc-950' : ''"
                >
                  <div v-if="channel.type !== 'voice'" class="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border border-zinc-950" :class="getPresenceStatusColorClass(getUserPresenceStatus(getVoiceParticipantUser(participant)))"></div>
                </AppAvatar>
                <span class="truncate flex-1 font-medium">{{ getVoiceParticipantUser(participant).username }}</span>
                <span v-if="channel.type === 'drive' && driveStore.getSpeedLabel(participant.id, channel.id)" class="shrink-0 text-[10px] tabular-nums text-indigo-300" title="Current GPS speed (approximate)">{{ driveStore.getSpeedLabel(participant.id, channel.id) }}</span>
                <div class="flex items-center gap-1 ml-2">
                  <MicOff v-if="participant.isMuted || participant.isDeafened" class="w-3 h-3 text-red-400" />
                  <MonitorUp v-if="isUserScreenSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Screen sharing" />
                  <Camera v-if="isUserCameraSharing(participant.id)" class="w-3.5 h-3.5 text-green-400" title="Camera sharing" />
                  <div v-if="participant.isDeafened" class="relative flex items-center justify-center">
                    <Headphones class="w-3 h-3 text-red-400" />
                    <div class="absolute w-3.5 h-[1.5px] bg-red-400 rotate-45 rounded-full"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="contextMenuVisible && canManageChannels" class="channel-context-menu fixed z-50 w-56 rounded-xl border border-white/10 bg-zinc-950 shadow-2xl py-1 backdrop-blur-md" :style="{ left: `${contextMenuX}px`, top: `${contextMenuY}px` }">
        <button v-if="contextMenuChannel" class="w-full px-3 py-2 text-left text-sm text-red-400 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="deleteChannelFromContextMenu">
          <Trash2 class="w-4 h-4" />
          Delete channel
        </button>
        <button v-if="canDeleteCategoryFromContextMenu" class="w-full px-3 py-2 text-left text-sm text-red-400 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="deleteCategoryFromContextMenu">
          <Trash2 class="w-4 h-4" />
          Delete category
        </button>
        <div v-if="shouldShowContextMenuDivider" class="my-1 border-t border-white/5"></div>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateChannelFromContextMenu('text')">
          <Hash class="w-4 h-4" />
          Create text channel
        </button>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateChannelFromContextMenu('voice')">
          <Volume2 class="w-4 h-4" />
          Create voice channel
        </button>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateChannelFromContextMenu('drive')">
          <Car class="w-4 h-4" />
          Create Drive Together channel
        </button>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateChannelFromContextMenu('rss')">
          <Rss class="w-4 h-4" />
          Create RSS channel
        </button>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateChannelFromContextMenu('folder')">
          <Folder class="w-4 h-4" />
          Create folder channel
        </button>
        <button class="w-full px-3 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-900/80 flex items-center gap-2 font-medium transition-colors" @click="openCreateCategoryFromContextMenu">
          <Plus class="w-4 h-4" />
          Create category
        </button>
      </div>

      <div
        v-if="voiceMemberMenuVisible && voiceMemberMenuUser"
        ref="voiceMemberMenuRef"
        class="voice-member-context-menu fixed z-50 w-64 rounded-xl border border-white/10 bg-zinc-950 shadow-2xl py-3 backdrop-blur-md"
        :style="{ left: `${voiceMemberMenuX}px`, top: `${voiceMemberMenuY}px` }"
        @click.stop
        @contextmenu.prevent.stop
      >
        <div class="px-3 pb-2 border-b border-white/5">
          <div class="text-xs font-bold text-white truncate">{{ voiceMemberMenuUser.username }}</div>
          <div class="text-[11px] font-medium text-zinc-500">Local voice settings</div>
        </div>
        <div class="px-3 py-3 border-b border-white/5">
          <div class="flex items-center justify-between mb-2">
            <label class="text-[11px] font-bold uppercase tracking-wider text-zinc-500">User Volume</label>
            <span class="text-[11px] font-semibold text-zinc-300">{{ selectedVoiceMemberVolumePercent }}%</span>
          </div>
          <input
            class="w-full accent-indigo-500"
            type="range"
            min="0"
            max="200"
            step="1"
            :value="selectedVoiceMemberVolumePercent"
            @input="setSelectedVoiceMemberVolume"
          />
        </div>
        <button
          class="w-full px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-zinc-900/80 flex items-center justify-between"
          :class="selectedVoiceMemberMuted ? 'text-red-300' : 'text-zinc-300 hover:text-white'"
          @click="toggleSelectedVoiceMemberMuted"
        >
          <span>{{ selectedVoiceMemberMuted ? 'Unmute locally' : 'Mute locally' }}</span>
          <span class="text-[11px] uppercase tracking-wider text-zinc-500">{{ selectedVoiceMemberMuted ? 'On' : 'Off' }}</span>
        </button>
      </div>
    </template>
    <template v-else>
      <div class="min-h-0 flex-1 overflow-auto flex items-center justify-center text-zinc-600 text-sm p-4 text-center font-medium">Select a connection to view channels</div>
    </template>

    <div v-if="webrtcStore.activeVoiceChannelId" ref="voiceStatsContainerRef" class="relative shrink-0 min-w-0">
      <div class="h-[52px] bg-zinc-900/50 px-3 flex items-center shrink-0 border-t border-white/5 cursor-pointer hover:bg-zinc-900 transition-colors" @click="showVoiceStats = !showVoiceStats">
        <div class="flex items-center flex-1 min-w-0">
          <div class="mr-2" :class="{ 'text-green-400': webrtcStore.connectionQuality === 'good', 'text-yellow-400': webrtcStore.connectionQuality === 'warning', 'text-red-400': webrtcStore.connectionQuality === 'bad' }">
            <Volume2 class="w-5 h-5" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-xs font-bold uppercase tracking-wider truncate" :class="{ 'text-green-400': webrtcStore.connectionQuality === 'good', 'text-yellow-400': webrtcStore.connectionQuality === 'warning', 'text-red-400': webrtcStore.connectionQuality === 'bad' }">Voice Connected</div>
            <div class="text-[11px] text-zinc-400 font-medium truncate mt-[1px] flex items-center gap-1.5">
              <span class="truncate">{{ chatStore.activeServerChannels.find(c => c.id === webrtcStore.activeVoiceChannelId)?.name || 'Voice Channel' }}</span>
              <CallDurationLabel
                v-if="webrtcStore.activeVoiceChannelId && webrtcStore.getCallStartedAt(webrtcStore.activeVoiceChannelId)"
                :channel-id="webrtcStore.activeVoiceChannelId!"
                class="shrink-0 text-[11px]"
              />
            </div>
          </div>
        </div>
        <button v-if="!webrtcStore.isDriveChannel" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors" :class="webrtcStore.screenProducer ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="webrtcStore.screenProducer ? 'Stop sharing screen' : 'Share screen'" :aria-label="webrtcStore.screenProducer ? 'Stop sharing screen' : 'Share screen'" @click.stop="webrtcStore.screenProducer ? webrtcStore.stopScreenShare() : webrtcStore.startScreenShare()">
          <MonitorUp class="w-5 h-5" />
        </button>
        <button v-if="!webrtcStore.isDriveChannel" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50" :disabled="webrtcStore.cameraShareStarting" :class="webrtcStore.cameraProducer ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="webrtcStore.cameraProducer ? 'Stop sharing camera' : 'Share camera'" :aria-label="webrtcStore.cameraProducer ? 'Stop sharing camera' : 'Share camera'" :aria-pressed="Boolean(webrtcStore.cameraProducer)" @click.stop="webrtcStore.cameraProducer ? webrtcStore.stopCameraShare() : webrtcStore.startCameraShare()">
          <CameraOff v-if="webrtcStore.cameraProducer" class="w-5 h-5" />
          <Camera v-else class="w-5 h-5" />
        </button>
        <button v-if="!webrtcStore.isDriveChannel && webrtcStore.cameraProducer" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors text-zinc-400 hover:text-zinc-300" title="Rotate camera 90 degrees" aria-label="Rotate shared camera 90 degrees" @click.stop="webrtcStore.rotateCamera()">
          <RotateCw class="w-4 h-4" />
        </button>
        <button v-else-if="webrtcStore.isDriveChannel" class="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50" :disabled="!driveStore.joinedChannelId" :class="driveStore.isSharing ? 'text-green-400 hover:text-green-300' : 'text-zinc-400 hover:text-zinc-300'" :title="driveStore.isSharing ? 'Stop sharing GPS location' : 'Share GPS location'" :aria-label="driveStore.isSharing ? 'Stop sharing GPS location' : 'Share GPS location'" :aria-pressed="driveStore.isSharing" @click.stop="driveStore.isSharing ? driveStore.stopSharing() : driveStore.startSharing()">
          <LocateFixed class="w-5 h-5" />
        </button>
        <button class="w-7 h-7 shrink-0 flex items-center justify-center rounded-lg hover:bg-white/10 text-zinc-400 hover:text-red-400 transition-colors" title="Disconnect" @click.stop="webrtcStore.leaveVoiceChannel()">
          <PhoneOff class="w-4 h-4" />
        </button>
      </div>

      <button
        v-if="phoneLayout && webrtcStore.isDriveChannel"
        class="w-full flex items-center justify-center gap-2 px-3 text-xs font-medium text-indigo-300 bg-zinc-900/50 hover:bg-zinc-800 transition-colors border-t border-white/5"
        @click="emit('open-drive-channel', webrtcStore.activeVoiceChannelId)"
      >
        <Car class="w-4 h-4 shrink-0" />
        Open Drive Together
      </button>

      <div v-if="webrtcStore.micWarning" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.micWarning }}</div>
      <div v-if="webrtcStore.voiceSettings.mode === 'Push to talk' && !webrtcStore.isMuted && !webrtcStore.isDeafened" class="px-3 py-1 text-xs text-zinc-300">
        {{ webrtcStore.talking ? 'Talking' : `Hold ${webrtcStore.voiceSettings.key.replace(/^Key/, '')} to talk` }}
      </div>
      <div v-if="webrtcStore.screenShareError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.screenShareError }}</div>
      <div v-if="!webrtcStore.isDriveChannel && webrtcStore.cameraShareError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ webrtcStore.cameraShareError }}</div>
      <div v-if="webrtcStore.isDriveChannel && driveStore.locationError" class="voice-error px-3 py-1 text-[11px] leading-4 text-amber-300 bg-amber-950/30 border-b border-amber-700/40" role="alert">{{ driveStore.locationError }}</div>

      <div v-if="showVoiceStats" class="voice-stats absolute bottom-[56px] left-2 w-64 bg-zinc-950 rounded-xl shadow-2xl border border-white/10 p-4 z-50">
        <div class="flex justify-between items-center mb-3">
          <h3 class="text-xs font-bold text-zinc-300 uppercase tracking-widest">Voice Connection</h3>
          <div class="text-[10px] font-bold px-2 py-0.5 rounded-full" :class="{ 'bg-green-500/10 text-green-400 border border-green-500/20': webrtcStore.connectionQuality === 'good', 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20': webrtcStore.connectionQuality === 'warning', 'bg-red-500/10 text-red-400 border border-red-500/20': webrtcStore.connectionQuality === 'bad' }">{{ webrtcStore.ping }} ms</div>
        </div>

        <div class="space-y-4">
          <div>
            <div class="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider mb-1.5 flex justify-between"><span>Ping History</span></div>
            <div class="h-10 flex items-end gap-[2px] bg-zinc-900 border border-white/5 p-1 rounded-lg">
              <div v-for="(p, i) in webrtcStore.pingHistory" :key="i" class="flex-1 rounded-xs min-w-[2px]" :style="{ height: `${Math.min(100, Math.max(5, (p / 300) * 100))}%` }" :class="{ 'bg-green-500': p < 100, 'bg-yellow-500': p >= 100 && p < 250, 'bg-red-500': p >= 250 }"></div>
            </div>
          </div>

          <div>
            <div class="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider mb-1 flex justify-between">
              <span>Bandwidth</span>
              <span class="text-zinc-300">{{ formattedBandwidth }}</span>
            </div>
          </div>

          <button
            type="button"
            class="flex w-full items-center justify-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            @click.stop="openRoomAnalytics"
          >
            <Activity class="w-3.5 h-3.5" />
            Full Room Analytics
          </button>
        </div>
      </div>
    </div>

    <div class="user-panel h-[52px] bg-zinc-900 border-t border-white/5 px-2 flex items-center shrink-0">
      <div class="flex items-center hover:bg-zinc-800/80 p-1.5 rounded-lg cursor-pointer flex-1 min-w-0 transition-colors" @contextmenu="openUserStatusMenu">
        <AppAvatar
          :src="userPanelAvatarUrl"
          :fallback="userPanelName"
          wrapper-class="w-8 h-8 rounded-full bg-indigo-500/20 text-indigo-400 relative shrink-0 flex items-center justify-center font-bold text-sm overflow-visible"
          image-class="w-full h-full object-cover rounded-full"
          :class="chatStore.currentUser && isVoiceUserSpeaking(chatStore.currentUser.id) ? 'ring-2 ring-green-500 ring-offset-1 ring-offset-zinc-900' : ''"
        />
        <div class="ml-2.5 flex-1 min-w-0">
          <div class="text-[13px] font-bold text-white truncate drop-shadow-xs">{{ userPanelName }}</div>
          <div class="text-[11px] font-medium text-zinc-400 flex items-center gap-1.5 truncate mt-0.5">
            <span class="w-1.5 h-1.5 rounded-full" :class="getPresenceStatusColorClass(currentPresenceStatus)"></span>
            {{ hasCurrentUser ? getPresenceStatusLabel(currentPresenceStatus) : 'Offline' }}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-0.5 ml-1 shrink-0">
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors" title="Settings" @click="emit('open-admin')">
          <Settings class="w-4 h-4" />
        </button>
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed" :disabled="!webrtcStore.activeVoiceChannelId" :class="webrtcStore.isMuted || webrtcStore.isDeafened ? 'text-red-400' : 'text-zinc-400 hover:text-white'" :title="webrtcStore.isMuted || webrtcStore.isDeafened ? 'Unmute' : 'Mute'" @click="webrtcStore.toggleMute()">
          <MicOff v-if="webrtcStore.isMuted || webrtcStore.isDeafened" class="w-4 h-4" />
          <Mic v-else class="w-4 h-4" />
        </button>
        <button class="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-zinc-800 transition-colors relative disabled:opacity-50 disabled:cursor-not-allowed" :disabled="!webrtcStore.activeVoiceChannelId" :class="webrtcStore.isDeafened ? 'text-red-400' : 'text-zinc-400 hover:text-white'" :title="webrtcStore.isDeafened ? 'Undeafen' : 'Deafen'" @click="webrtcStore.toggleDeafen()">
          <Headphones class="w-4 h-4" />
          <div v-if="webrtcStore.isDeafened" class="absolute w-5 h-[1.5px] bg-red-400 rotate-45 rounded-full"></div>
        </button>
      </div>
    </div>

    <div v-if="userStatusMenuVisible && hasCurrentUser" ref="userStatusMenuRef" class="user-status-context-menu fixed z-50 w-56 rounded-xl border border-white/10 bg-zinc-950 shadow-2xl py-1 backdrop-blur-md" :style="{ left: `${userStatusMenuX}px`, top: `${userStatusMenuY}px` }">
      <button
        v-for="option in PRESENCE_OPTIONS"
        :key="option.value"
        class="w-full px-3 py-2 text-left text-sm flex items-center justify-between gap-2 font-medium transition-colors hover:bg-zinc-900/80"
        :class="currentPresenceStatus === option.value ? 'text-white' : 'text-zinc-300'"
        @click="selectPresenceStatus(option.value)"
      >
        <span class="flex items-center gap-2">
          <component :is="option.icon" class="w-4 h-4" />
          {{ option.label }}
        </span>
        <span class="w-2.5 h-2.5 rounded-full" :class="getPresenceStatusColorClass(option.value)"></span>
      </button>
    </div>
    <VoiceRoomAnalyticsModal
      v-if="showRoomAnalytics"
      v-model:visible="showRoomAnalytics"
      :channel-id="webrtcStore.activeVoiceChannelId"
      :channel-name="chatStore.activeServerChannels.find(c => c.id === webrtcStore.activeVoiceChannelId)?.name || 'Voice Channel'"
    />
  </aside>
</template>

<style scoped>
.phone-layout button {
  min-width: 44px;
  min-height: 44px;
  flex-shrink: 0;
}

.phone-layout header {
  padding-inline: 8px;
}

.phone-layout header > div {
  gap: 0;
}

.phone-layout header button {
  display: flex;
  align-items: center;
  justify-content: center;
}

.phone-layout .channel-scroll .cursor-pointer {
  min-height: 44px;
}

.phone-layout .channel-scroll svg {
  flex-shrink: 0;
}

.phone-layout .channel-scroll button {
  opacity: 1;
}

.phone-layout .user-panel {
  height: auto;
  min-height: calc(52px + env(safe-area-inset-bottom, 0px));
  padding-bottom: env(safe-area-inset-bottom, 0px);
}

.phone-layout .voice-error {
  max-height: min(64px, 15dvh);
  overflow: auto;
  overflow-wrap: anywhere;
}

.phone-layout .voice-stats {
  bottom: calc(100% + 4px);
  width: calc(100% - 16px);
  max-height: 40dvh;
  overflow: auto;
}
</style>
