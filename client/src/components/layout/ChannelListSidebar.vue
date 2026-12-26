<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ChevronRight, Link, Plus, Settings, Trash2 } from 'lucide-vue-next'
import { useChatStore, type Channel, type ServerRole } from '../../stores/chat'
import { useUnreadMentionsStore } from '../../stores/unreadMentions'
import { useNotificationsStore } from '../../stores/notifications'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { useWebRtcStore } from '../../stores/webrtc'
import { openMenu } from '../../ui/menus'
import {
  buildChannelListView,
  sortChannels,
  type ChannelListChannelInput,
  type ChannelListView,
  type ChannelListViewChannel,
  type ChannelListViewInput
} from '../../utils/channelListCore'
import { computeChannelListViewInWorker, isChannelListWorkerAvailable } from '../../utils/channelListWorkerClient'
import { openCreateChannel } from '../../ui/channelDialogs'
import ChannelListItem from './sidebar/ChannelListItem.vue'
import EventsButton from '../events/EventsButton.vue'
import UserPanel from './sidebar/UserPanel.vue'
import VoiceConnectionPanel from './sidebar/VoiceConnectionPanel.vue'

const props = withDefaults(defineProps<{
  canOpenServerSettings: boolean
  /** On the whole server. A single channel or category can allow it on its own. */
  canManageChannels: boolean
  phoneLayout?: boolean
}>(), { phoneLayout: false })

const emit = defineEmits<{
  (e: 'open-server-settings'): void
  (e: 'open-invite'): void
  (e: 'remove-server'): void
  (e: 'open-admin'): void
  (e: 'open-channel'): void
  (e: 'reopen-voice', channelId: string): void
}>()

const chatStore = useChatStore()
const webrtcStore = useWebRtcStore()
const voiceControl = useVoiceControlStore()
const unreadMentions = useUnreadMentionsStore()
const notificationsStore = useNotificationsStore()

const canManageChannel = (channelId: string) => chatStore.canInChannel(channelId, 'manage_channels')
const canCreateIn = (categoryId: string | null) => chatStore.canInCategory(categoryId, 'manage_channels')
const draggedCategoryId = ref<string | null>(null)
const dragOverCategoryTargetId = ref<string | null>(null)
const draggedChannelId = ref<string | null>(null)
const dragOverChannelId = ref<string | null>(null)
const dragOverCategoryId = ref<string | null>(null)
const dragOverUncategorized = ref(false)
const collapsedCategoryIds = ref<string[]>([])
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
    ...(channel.parent_id ? { parent_id: channel.parent_id, locked: channel.locked } : {}),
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

/** Followed threads that are open or have something unread, and the one that is being looked at. Oldest first, so that they stay in their place. */
const listedThreads = computed(() => chatStore.channels
  .filter(({ id, type, archived }) => type === 'thread' && (id === chatStore.activeMainPanel.channelId
    || (chatStore.followedThreadIds.has(id) && (!archived || chatStore.unreadChannelIds.has(id)))))
  .sort((a, b) => (chatStore.threads.get(a.id)?.created_at ?? 0) - (chatStore.threads.get(b.id)?.created_at ?? 0)))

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
    threads: listedThreads.value.map(toChannelListChannel),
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
    unreadChannelIds: notificationsStore.unreadChannelIds,
    mutedChannelIds: [...notificationsStore.mutedChannelIds],
    mentionedChannelIds: [...unreadMentions.channelIds],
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
  if (!canManageChannel(channel.id)) return
  startMove(event, channel.id)
  draggedChannelId.value = channel.id
  dragOverChannelId.value = channel.id
  dragOverCategoryId.value = channel.category_id ?? null
  dragOverUncategorized.value = channel.category_id == null
}

const handleDragOver = (event: DragEvent, channel: Channel) => {
  if (!draggedChannelId.value || draggedChannelId.value === channel.id) return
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
  if (!draggedChannelId.value || draggedChannelId.value === targetChannel.id) {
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
  if (!draggedChannelId.value) return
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
  if (!draggedChannelId.value) {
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
    canManageChannel(channel.id) ? 'admin-draggable-channel' : '',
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

const handleChannelClick = (channel: Channel) => {
  if (channel.type === 'voice' || channel.type === 'drive') {
    chatStore.setActiveVoicePanel(channel.id)
    if (voiceControl.canJoin(channel.id)) webrtcStore.joinVoiceChannel(channel.id)
  } else chatStore.setActiveChannel(channel.id)
  emit('open-channel')
}

onUnmounted(() => {
  isChannelListSidebarUnmounted = true
  channelListWorkerRequestGeneration.value += 1
  workerChannelListView.value = null
})
</script>

<template>
  <aside class="long-press-menu bg-zinc-950 flex flex-col min-h-0" :class="phoneLayout ? 'phone-layout flex-1 min-w-0 w-auto' : 'w-60 shrink-0'">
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

      <div class="channel-scroll min-h-0 flex-1 overflow-auto p-3 space-y-1 custom-scrollbar" @contextmenu="openMenu($event, 'channelList', {})">
        <EventsButton />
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
            @contextmenu="openMenu($event, 'category', { categoryId: category.id })">
            <div
              tabindex="0"
              role="button"
              :aria-expanded="!category.isCollapsed"
              class="flex min-w-0 flex-1 items-center rounded-sm text-xs font-bold text-zinc-500 group-hover:text-zinc-300 uppercase tracking-widest transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400"
              @keydown.enter="toggleCategoryCollapsed(category.id)"
              @keydown.space.prevent="toggleCategoryCollapsed(category.id)"
            >
              <ChevronDown v-if="!category.isCollapsed" class="w-3 h-3 mr-1 shrink-0" />
              <ChevronRight v-else class="w-3 h-3 mr-1 shrink-0" />
              <span class="truncate">{{ category.name }}</span>
            </div>
            <button v-if="canCreateIn(category.id)" type="button" class="text-zinc-500 hover:text-zinc-300 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all font-bold touch:opacity-100" title="Create channel" aria-label="Create channel" @click.stop="openCreateChannel({ categoryId: category.id })">
              <Plus class="w-3.5 h-3.5" />
            </button>
          </div>

          <template v-if="category.showChannels">
            <ChannelListItem
              v-for="channel in category.channels"
              :key="channel.id"
              :channel="channel"
              :class="channelRowClass(channel)"
              :draggable="canManageChannel(channel.id)"
              @click="handleChannelClick(channel)"
              @dragstart="handleDragStart($event, channel)"
              @dragover="handleDragOver($event, channel)"
              @drop.stop.prevent="handleDrop(channel)"
              @dragend="handleDragEnd"
              @contextmenu="openMenu($event, 'channel', { channel })"
            />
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
          <div class="pt-2 pb-1.5 px-2 flex items-center justify-between group cursor-pointer" @contextmenu="openMenu($event, 'category', { categoryId: null })">
            <div class="text-xs font-bold text-zinc-500 group-hover:text-zinc-300 uppercase tracking-widest transition-colors">Channels</div>
            <button v-if="canCreateIn(null)" type="button" class="text-zinc-500 hover:text-zinc-300 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all font-bold touch:opacity-100" title="Create channel" aria-label="Create channel" @click.stop="openCreateChannel({ categoryId: null })">
              <Plus class="w-3.5 h-3.5" />
            </button>
          </div>

          <ChannelListItem
            v-for="channel in channelListView.uncategorized.channels"
            :key="channel.id"
            :channel="channel"
            :class="channelRowClass(channel)"
            :draggable="canManageChannel(channel.id)"
            @click="handleChannelClick(channel)"
            @dragstart="handleDragStart($event, channel)"
            @dragover="handleDragOver($event, channel)"
            @drop.stop.prevent="handleDrop(channel)"
            @dragend="handleDragEnd"
            @contextmenu="openMenu($event, 'channel', { channel })"
          />
        </div>
      </div>
    </template>
    <template v-else>
      <div class="min-h-0 flex-1 overflow-auto flex items-center justify-center text-zinc-600 text-sm p-4 text-center font-medium">Select a connection to view channels</div>
    </template>

    <VoiceConnectionPanel v-if="webrtcStore.activeVoiceChannelId" :phone-layout="phoneLayout" @reopen-voice="emit('reopen-voice', $event)" />
    <UserPanel :phone-layout="phoneLayout" @open-admin="emit('open-admin')" />
  </aside>
</template>

<style scoped src="./sidebar/phoneSidebar.css"></style>
