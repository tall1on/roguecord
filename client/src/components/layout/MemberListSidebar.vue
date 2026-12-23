<script setup lang="ts">
 import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
 import AppAvatar from '../common/AppAvatar.vue'
 import { useChatStore, type ModerationDeleteMode, type User } from '../../stores/chat'
 import {
   buildMemberListView,
   createChatViewRoleContext,
   toChatViewUser,
   type ChatViewMemberListView,
   type ChatViewMembersInput,
   type ChatViewMemberViewData
 } from '../../utils/chatViewCore'
 import { computeMembersViewInWorker, isChatViewWorkerAvailable } from '../../utils/chatViewWorkerClient'
 import { keepMenuInView } from '../../utils/menuPosition'

const chatStore = useChatStore()

const showModerationModal = ref(false)
const moderationAction = ref<'kick' | 'ban'>('kick')
const selectedMember = ref<User | null>(null)
const reason = ref('')
const deleteMode = ref<ModerationDeleteMode>('none')
const isAssigningRoles = ref(false)
const contextMenuRef = ref<HTMLElement | null>(null)
const contextMenu = ref<{ visible: boolean; x: number; y: number; member: User | null }>({
  visible: false,
  x: 0,
  y: 0,
  member: null
})
const blacklistIdentity = ref(true)
const blacklistIp = ref(false)

const canManageRoles = computed(() => chatStore.currentUserHasPermission('manage_roles'))
const canModerateMembers = computed(() => chatStore.currentUserHasPermission('moderate_members'))

const assignableRoles = computed(() => chatStore.getAssignableRoles())

const memberPageSize = 50
const memberLimit = ref(memberPageSize)
const memberScroller = ref<HTMLElement | null>(null)
const pageEnd = ref<HTMLElement | null>(null)

watch([() => chatStore.activeConnectionId, () => chatStore.server?.id], () => {
  memberLimit.value = memberPageSize
  if (memberScroller.value) memberScroller.value.scrollTop = 0
})

watch(pageEnd, (target, _, onCleanup) => {
  if (!target) return
  const observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting && target === pageEnd.value) memberLimit.value += memberPageSize
  }, { root: memberScroller.value, rootMargin: '0px 0px 300px' })
  observer.observe(target)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

const memberViewInput = computed<ChatViewMembersInput>(() => ({
  users: chatStore.users.map((user) => toChatViewUser(user)),
  roleContext: createChatViewRoleContext(chatStore.serverRoles),
  onlineUserIds: Array.from(chatStore.onlineUserIds)
}))

const syncMemberListView = computed<ChatViewMemberListView>(() => buildMemberListView(memberViewInput.value))
type WorkerMemberListState = {
  generation: number
  view: ChatViewMemberListView
}
const workerMemberListView = shallowRef<WorkerMemberListState | null>(null)
const isWorkerMembersAvailable = ref(isChatViewWorkerAvailable())
const memberWorkerRequestGeneration = ref(0)
let isMemberSidebarUnmounted = false

watch(
  () => ({
    input: memberViewInput.value,
    connectionId: chatStore.activeConnectionId ?? null,
    server: chatStore.server
  }),
  ({ input, connectionId, server }, previous) => {
    const requestGeneration = ++memberWorkerRequestGeneration.value
    const didConnectionChange = !previous
      || previous.connectionId !== connectionId
      || previous.server !== server
    if (didConnectionChange) {
      workerMemberListView.value = null
    }
    if (!isWorkerMembersAvailable.value) {
      return
    }
    void computeMembersViewInWorker(input)
      .then((view) => {
        if (isMemberSidebarUnmounted || requestGeneration !== memberWorkerRequestGeneration.value) {
          return
        }
        workerMemberListView.value = {
          generation: requestGeneration,
          view
        }
      })
      .catch(() => {
        if (isMemberSidebarUnmounted || requestGeneration !== memberWorkerRequestGeneration.value) {
          return
        }
        isWorkerMembersAvailable.value = false
        workerMemberListView.value = null
      })
  },
  { immediate: true }
)

const memberListView = computed<ChatViewMemberListView>(() => {
  const workerState = workerMemberListView.value
  if (
    isWorkerMembersAvailable.value
    && workerState
    && workerState.generation === memberWorkerRequestGeneration.value
  ) {
    return workerState.view
  }
  return syncMemberListView.value
})

const usersById = computed(() => {
  const map = new Map<string, User>()
  for (const user of chatStore.users) {
    map.set(user.id, user)
  }
  return map
})

type ResolvedMember = {
  user: User
  view: ChatViewMemberViewData
}

type ResolvedMemberGroup = {
  roleId: string
  heading: string
  color: string
  total: number
  members: ResolvedMember[]
}

const resolveMembers = (memberIds: readonly string[], list: ChatViewMemberListView): ResolvedMember[] => {
  const result: ResolvedMember[] = []
  const userMap = usersById.value
  for (const memberId of memberIds) {
    const user = userMap.get(memberId)
    const view = list.membersById[memberId]
    if (user && view) {
      result.push({ user, view })
    }
  }
  return result
}

const visibleMembers = computed(() => {
  const list = memberListView.value
  const groups: ResolvedMemberGroup[] = []
  let remaining = memberLimit.value
  for (const group of list.groups) {
    if (!remaining) break
    const members = resolveMembers(group.memberIds.slice(0, remaining), list)
    remaining -= members.length
    if (members.length === 0) {
      continue
    }
    const firstView = members[0]?.view
    groups.push({
      roleId: group.roleId,
      heading: firstView?.roleHeading || group.heading,
      color: firstView?.roleColor || '#71717a',
      total: group.memberIds.length,
      members
    })
  }
  return {
    groups,
    offline: resolveMembers(list.offlineMemberIds.slice(0, remaining), list)
  }
})

const canModerate = (user: User) => chatStore.canManageTargetUser(user, 'moderate_members') && canModerateMembers.value

const canAssignRolesToMember = (user: User | null | undefined) => {
  if (!user || !canManageRoles.value) return false
  return chatStore.canManageTargetUser(user, 'manage_roles')
}

const canOpenMemberContextMenu = (user: User) => canModerate(user) || canAssignRolesToMember(user)

const resetModerationForm = () => {
  reason.value = ''
  deleteMode.value = 'none'
  blacklistIdentity.value = true
  blacklistIp.value = false
}

const closeContextMenu = () => {
  contextMenu.value = {
    visible: false,
    x: 0,
    y: 0,
    member: null
  }
}

const isRoleAssignedToMember = (user: User | null, roleId: string) => {
  if (!user) return false
  return Array.isArray(user.role_ids) && user.role_ids.includes(roleId)
}

const toggleRoleAssignment = async (roleId: string) => {
  const listed = contextMenu.value.member
  const member = chatStore.users.find((user) => user.id === listed?.id) ?? listed
  if (!member || !chatStore.server?.id || isAssigningRoles.value || !canAssignRolesToMember(member)) return

  const role = assignableRoles.value.find((entry) => entry.id === roleId)
  if (!role) return

  const currentRoleIds = Array.isArray(member.role_ids) ? member.role_ids : []
  const nextRoleIds = currentRoleIds.includes(roleId)
    ? currentRoleIds.filter((id) => id !== roleId)
    : [...currentRoleIds, roleId]

  isAssigningRoles.value = true
  try {
    await chatStore.assignMemberRoles(chatStore.server.id, member.id, nextRoleIds)
  } catch (error) {
    console.warn('Could not change the roles:', error)
  } finally {
    // The menu may have been closed or opened for somebody else meanwhile.
    if (contextMenu.value.member?.id === member.id) {
      contextMenu.value = { ...contextMenu.value, member: chatStore.users.find((user) => user.id === member.id) ?? null }
    }
    isAssigningRoles.value = false
  }
}

const getRoleButtonClass = (assigned: boolean) => {
  if (assigned) {
    return 'text-white bg-zinc-900/90'
  }

  return 'text-zinc-300 hover:text-white hover:bg-zinc-900'
}

const openContextMenu = (event: MouseEvent, user: User) => {
  if (!canOpenMemberContextMenu(user)) {
    closeContextMenu()
    return
  }

  event.preventDefault()
  event.stopPropagation()

  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    member: user
  }
  void nextTick(() => {
    if (contextMenuRef.value) Object.assign(contextMenu.value, keepMenuInView(contextMenuRef.value, event.clientX, event.clientY))
  })
}

const openModerationFromContextMenu = (action: 'kick' | 'ban') => {
  const member = contextMenu.value.member
  if (!member) return
  closeContextMenu()
  openModeration(member, action)
}

const openModeration = (user: User, action: 'kick' | 'ban') => {
  if (!canModerate(user)) return
  moderationAction.value = action
  selectedMember.value = user
  resetModerationForm()
  showModerationModal.value = true
}

const closeModeration = () => {
  showModerationModal.value = false
  selectedMember.value = null
}

const canSubmitBan = computed(() => {
  if (moderationAction.value !== 'ban') return true
  return blacklistIdentity.value || blacklistIp.value
})

const targetIp = computed(() => {
  if (!selectedMember.value) return null
  return chatStore.memberIps[selectedMember.value.id] || null
})

const submitModeration = () => {
  if (!selectedMember.value) return

  if (moderationAction.value === 'kick') {
    chatStore.kickMember(selectedMember.value.id, {
      reason: reason.value,
      deleteMode: deleteMode.value,
      deleteHours: deleteMode.value === 'hours' ? 1 : undefined
    })
  } else {
    if (!canSubmitBan.value) {
      return
    }
    chatStore.banMember(selectedMember.value.id, {
      reason: reason.value,
      deleteMode: deleteMode.value,
      deleteHours: deleteMode.value === 'hours' ? 1 : undefined,
      blacklistIdentity: blacklistIdentity.value,
      blacklistIp: blacklistIp.value
    })
  }

  closeModeration()
}

onMounted(() => {
  window.addEventListener('click', closeContextMenu)
  window.addEventListener('contextmenu', closeContextMenu)
})

onUnmounted(() => {
  isMemberSidebarUnmounted = true
  memberWorkerRequestGeneration.value += 1
  workerMemberListView.value = null
  window.removeEventListener('click', closeContextMenu)
  window.removeEventListener('contextmenu', closeContextMenu)
})
</script>

<template>
  <aside v-if="chatStore.isConnected && chatStore.activeChannelId" class="long-press-menu w-70 bg-zinc-950 flex flex-col shrink-0 border-l border-white/5">
    <div ref="memberScroller" class="flex-1 overflow-y-auto p-4 space-y-6 custom-scrollbar">
      <div v-for="group in visibleMembers.groups" :key="group.roleId">
        <h3 class="text-xs font-bold uppercase tracking-widest mb-3 px-2" :style="{ color: group.color }">
          {{ group.heading }} — {{ group.total }}
        </h3>
        <div class="space-y-0.5">
          <div
            v-for="member in group.members"
            :key="member.user.id"
            class="flex items-center px-2 py-1.5 hover:bg-zinc-900/80 rounded-lg cursor-pointer group transition-colors duration-200"
            @contextmenu="openContextMenu($event, member.user)"
          >
            <AppAvatar
              :src="member.user.avatar_url"
              :fallback="member.user.username"
              wrapper-class="relative w-8 h-8 rounded-full bg-indigo-500/20 text-indigo-400 shrink-0 flex items-center justify-center font-bold mr-3 text-sm overflow-visible"
              image-class="w-full h-full object-cover rounded-full"
            >
              <div class="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-zinc-950 group-hover:border-zinc-900 transition-colors" :class="member.view.presenceColorClass"></div>
            </AppAvatar>
            <div class="flex-1 min-w-0">
              <div class="text-[13px] font-semibold truncate transition-colors group-hover:text-white" :style="{ color: member.view.onlineColor }">{{ member.user.username }}</div>
              <div v-if="member.view.statusLine" v-twemoji="member.view.statusLine" class="text-[11px] text-zinc-500 truncate mt-0.5 transition-colors group-hover:text-zinc-400"></div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="visibleMembers.offline.length > 0">
        <h3 class="text-xs font-bold text-zinc-500 uppercase tracking-widest mb-3 px-2">
          Offline — {{ memberListView.offlineMemberIds.length }}
        </h3>
        <div class="space-y-0.5">
          <div
            v-for="member in visibleMembers.offline"
            :key="member.user.id"
            class="flex items-center px-2 py-1.5 hover:bg-zinc-900/80 rounded-lg cursor-pointer group opacity-60 hover:opacity-100 transition-all duration-200"
            @contextmenu="openContextMenu($event, member.user)"
          >
            <AppAvatar
              :src="member.user.avatar_url"
              :fallback="member.user.username"
              wrapper-class="relative w-8 h-8 rounded-full bg-zinc-800 shrink-0 flex items-center justify-center text-zinc-400 font-bold mr-3 text-sm overflow-visible"
              image-class="w-full h-full object-cover rounded-full grayscale opacity-70 group-hover:opacity-100 transition-opacity"
            >
              <div class="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-zinc-950 group-hover:border-zinc-900 transition-colors" :class="member.view.presenceColorClass"></div>
            </AppAvatar>
            <div class="flex-1 min-w-0">
              <div class="text-[13px] font-medium truncate transition-colors group-hover:text-zinc-300" :style="{ color: member.view.offlineColor }">{{ member.user.username }}</div>
              <div v-if="member.view.statusLine" v-twemoji="member.view.statusLine" class="text-[11px] text-zinc-600 truncate mt-0.5 transition-colors group-hover:text-zinc-500"></div>
            </div>
          </div>
        </div>
      </div>
      <div v-if="memberLimit < chatStore.users.length" :key="memberLimit" ref="pageEnd" class="h-px" aria-hidden="true"></div>
    </div>

    <div
      v-if="contextMenu.visible"
      ref="contextMenuRef"
      class="fixed z-[70] min-w-[14rem] max-w-[calc(100vw-1rem)] max-h-[calc(100vh-1rem)] overflow-y-auto custom-scrollbar bg-zinc-950 border border-white/10 rounded-xl shadow-2xl py-1 backdrop-blur-md"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @click.stop
    >
      <div v-if="contextMenu.member && canAssignRolesToMember(contextMenu.member) && assignableRoles.length > 0" class="px-1 py-1 border-b border-white/5 mb-1">
        <div class="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-zinc-500">Roles</div>
        <button
          v-for="role in assignableRoles"
          :key="role.id"
          class="w-full flex items-center justify-between gap-3 text-left px-3 py-2 text-sm font-medium rounded-lg transition-colors disabled:opacity-50"
          :class="getRoleButtonClass(isRoleAssignedToMember(contextMenu.member, role.id))"
          :disabled="isAssigningRoles"
          @click="toggleRoleAssignment(role.id)"
        >
          <span class="flex items-center gap-2 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" :style="{ backgroundColor: role.color || '#71717a' }"></span>
            <span class="truncate">{{ role.name }}</span>
          </span>
          <span class="text-[11px] uppercase tracking-wider text-zinc-500">{{ isRoleAssignedToMember(contextMenu.member, role.id) ? 'On' : 'Off' }}</span>
        </button>
      </div>
      <button
        v-if="contextMenu.member && canModerate(contextMenu.member)"
        class="w-full text-left px-3 py-2 text-sm text-zinc-300 hover:text-white hover:bg-zinc-900 font-medium transition-colors"
        @click="openModerationFromContextMenu('kick')"
      >
        Kick
      </button>
      <button
        v-if="contextMenu.member && canModerate(contextMenu.member)"
        class="w-full text-left px-3 py-2 text-sm text-red-400 hover:text-red-300 hover:bg-zinc-900 font-medium transition-colors"
        @click="openModerationFromContextMenu('ban')"
      >
        Ban
      </button>
    </div>

    <div v-if="showModerationModal && selectedMember" class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs">
      <div class="bg-zinc-950 border border-white/10 p-6 rounded-xl shadow-2xl w-[28rem] max-w-[95vw] max-h-[95vh] overflow-y-auto">
        <h2 class="text-xl font-bold text-white mb-2 tracking-tight">
          {{ moderationAction === 'ban' ? 'Ban member' : 'Kick member' }}: {{ selectedMember.username }}
        </h2>
        <p class="text-sm text-zinc-400 mb-6">
          {{ moderationAction === 'ban' ? 'This user will lose access to the server.' : 'This user will be removed from the server session.' }}
        </p>

        <div class="space-y-4">
          <div>
            <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Reason (optional)</label>
            <div class="relative bg-zinc-900 border border-white/5 rounded-lg focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
              <textarea
                v-model="reason"
                rows="3"
                class="w-full bg-transparent text-white p-2.5 focus:outline-hidden text-sm placeholder:text-zinc-600 font-medium resize-none shadow-xs"
                placeholder="Enter moderation reason"
              />
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Delete message history</label>
            <div class="relative bg-zinc-900 border border-white/5 rounded-lg focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
              <select
                v-model="deleteMode"
                class="w-full bg-transparent text-white p-2.5 outline-hidden text-sm font-medium appearance-none"
              >
                <option value="none" class="bg-zinc-900">Do not delete messages</option>
                <option value="hours" class="bg-zinc-900">Delete last hour of messages</option>
                <option value="all" class="bg-zinc-900">Delete all messages</option>
              </select>
            </div>
          </div>

          <div v-if="moderationAction === 'ban'" class="border border-white/5 rounded-xl p-4 bg-zinc-900/60 shadow-xs mt-2">
            <div class="text-xs font-bold text-zinc-300 uppercase tracking-wider mb-2">Blacklist options</div>
            <p class="text-[11px] font-medium text-zinc-500 mb-4">Select at least one blacklist target.</p>
            <label class="flex items-center gap-3 text-sm text-zinc-200 mb-3 cursor-pointer hover:text-white transition-colors">
              <input v-model="blacklistIdentity" type="checkbox" class="accent-indigo-500 w-4 h-4 bg-zinc-950 border-white/10" />
              <span class="font-medium">Blacklist account identity</span>
            </label>
            <label class="flex items-center gap-3 text-sm text-zinc-200 mb-4 cursor-pointer hover:text-white transition-colors">
              <input v-model="blacklistIp" type="checkbox" class="accent-indigo-500 w-4 h-4 bg-zinc-950 border-white/10" />
              <span class="font-medium">Blacklist current IP</span>
            </label>
            <p class="text-xs font-medium text-zinc-500 bg-zinc-950/50 p-2 rounded-sm border border-white/5 inline-block">
              Target IP:
              <span class="text-zinc-300">{{ targetIp || 'Unavailable' }}</span>
            </p>
            <p v-if="!canSubmitBan" class="text-[11px] font-bold text-red-400 mt-3 flex items-center gap-1.5"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>Select identity and/or IP blacklist for ban.</p>
          </div>
        </div>

        <div class="flex justify-end gap-3 mt-8 pt-4 border-t border-white/5">
          <button @click="closeModeration" class="text-zinc-400 hover:text-white text-sm font-medium transition-colors">Cancel</button>
          <button
            @click="submitModeration"
            class="text-white px-5 py-2 rounded-lg font-medium shadow-xs transition-colors"
            :class="moderationAction === 'ban' ? 'bg-red-500 hover:bg-red-600 disabled:opacity-50 disabled:hover:bg-red-500' : 'bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:hover:bg-indigo-600'"
            :disabled="!canSubmitBan"
          >
            Confirm {{ moderationAction === 'ban' ? 'Ban' : 'Kick' }}
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>
