<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useChatStore, type User } from '../../stores/chat'
import { openMenu } from '../../ui/menus'
import {
  buildMemberListView,
  createChatViewRoleContext,
  toChatViewUser,
  type ChatViewMemberListView,
  type ChatViewMembersInput,
  type ChatViewMemberViewData
} from '../../utils/chatViewCore'
import { computeMembersViewInWorker, isChatViewWorkerAvailable } from '../../utils/chatViewWorkerClient'
import MemberRow from './sidebar/MemberRow.vue'

const chatStore = useChatStore()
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
      color: firstView?.roleColor || 'var(--color-zinc-500)',
      total: group.memberIds.length,
      members
    })
  }
  return {
    groups,
    offline: resolveMembers(list.offlineMemberIds.slice(0, remaining), list)
  }
})

onUnmounted(() => {
  isMemberSidebarUnmounted = true
  memberWorkerRequestGeneration.value += 1
  workerMemberListView.value = null
})
</script>

<template>
  <aside v-if="chatStore.isConnected && chatStore.activeChannelId" class="long-press-menu w-70 bg-zinc-950 flex flex-col shrink-0 border-l border-white/5">
    <div ref="memberScroller" class="flex-1 overflow-y-auto p-4 space-y-6 custom-scrollbar">
      <div v-for="group in visibleMembers.groups" :key="group.roleId">
        <h3 class="role-color text-xs font-bold uppercase tracking-widest mb-3 px-2" :style="{ color: group.color }">
          {{ group.heading }} — {{ group.total }}
        </h3>
        <div class="space-y-0.5">
          <MemberRow v-for="member in group.members" :key="member.user.id" v-bind="member" @contextmenu="openMenu($event, 'member', { user: member.user })" />
        </div>
      </div>

      <div v-if="visibleMembers.offline.length > 0">
        <h3 class="text-xs font-bold text-zinc-500 uppercase tracking-widest mb-3 px-2">
          Offline — {{ memberListView.offlineMemberIds.length }}
        </h3>
        <div class="space-y-0.5">
          <MemberRow v-for="member in visibleMembers.offline" :key="member.user.id" v-bind="member" offline @contextmenu="openMenu($event, 'member', { user: member.user })" />
        </div>
      </div>
      <div v-if="memberLimit < chatStore.users.length" :key="memberLimit" ref="pageEnd" class="h-px" aria-hidden="true"></div>
    </div>
  </aside>
</template>
