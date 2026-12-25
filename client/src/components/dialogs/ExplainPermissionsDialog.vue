<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import { describeReason, groupPermissions, relevantPermissions } from '../../utils/permissionView'
import type { PermissionReason, ServerPermission } from '../../utils/serverPermissions'
import AppAvatar from '../common/AppAvatar.vue'
import ChannelSelect from '../common/ChannelSelect.vue'
import PermissionResult from '../common/PermissionResult.vue'
import SearchInput from '../common/SearchInput.vue'
import SubjectPicker from '../common/SubjectPicker.vue'
import DialogFrame from '../ui/DialogFrame.vue'

const props = withDefaults(defineProps<{ userId?: string; channelId?: string }>(), { userId: '', channelId: '' })
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const channels = computed(() => chat.currentUserHasPermission('manage_roles')
  ? chat.activeServerChannels
  : chat.activeServerChannels.filter((channel) => chat.canInChannel(channel.id, 'manage_channels')))
const pickedChannelId = ref(props.channelId)
const channel = computed(() => channels.value.find(({ id }) => id === pickedChannelId.value) ?? channels.value[0])
const channelId = computed({ get: () => channel.value?.id ?? '', set: (id) => { pickedChannelId.value = id } })
const userId = ref(props.userId)
const user = computed(() => chat.users.find(({ id }) => id === userId.value))
const picking = ref(!props.userId)

const reasons = ref<Map<ServerPermission, PermissionReason> | null>(null)
const error = ref('')
let latest = 0

// Asks again when the roles of the member or what a role allows changes.
watch(() => [userId.value, channelId.value, user.value?.role_ids?.join(), chat.serverRoles] as const, async ([user_id, channel_id], previous) => {
  const request = ++latest
  error.value = ''
  if (user_id !== previous?.[0] || channel_id !== previous?.[1]) reasons.value = null
  if (!user_id || !channel_id) return
  try {
    const answer = await chat.request('explain_permissions', { user_id, channel_id }, (message) =>
      message.type === 'permission_explanation' && message.payload.user_id === user_id && message.payload.channel_id === channel_id ? message.payload : null)
    if (request !== latest) return
    reasons.value = new Map((answer.reasons as (PermissionReason & { permission: ServerPermission })[]).map((reason) => [reason.permission, reason]))
  } catch (problem) {
    if (request === latest) error.value = problem instanceof Error ? problem.message : 'Could not load the permissions'
  }
}, { immediate: true })

const search = ref('')
const names = computed(() => ({
  role: (id: string) => chat.serverRoles.find((role) => role.id === id)?.name ?? 'deleted role',
  category: chat.categories.find(({ id }) => id === channel.value?.category_id)?.name ?? '',
  channel: channel.value?.name ?? ''
}))
const sections = computed(() => {
  const here = new Set(relevantPermissions(channel.value?.type))
  const all = groupPermissions(search.value).flatMap((group) => group.permissions).map((permission) => {
    // A right that this version of the server does not know is not granted.
    const reason = reasons.value?.get(permission.key) ?? { granted: false, by: 'roles' as const, roleIds: [] }
    return { key: permission.key, label: permission.label, granted: reason.granted, reason: describeReason(reason, names.value) }
  })
  return [
    { id: 'here', label: 'In this channel', rights: all.filter(({ key }) => here.has(key)) },
    { id: 'other', label: 'Other rights', rights: all.filter(({ key }) => !here.has(key)) }
  ].filter((section) => section.rights.length > 0)
})

const pick = ({ id }: { id: string }) => {
  userId.value = id
  picking.value = false
}
</script>

<template>
  <DialogFrame title="Check permissions" description="What a member can do in a channel, and what decides it." width="w-[40rem]" @close="emit('close')">
    <div class="grid gap-4 sm:grid-cols-2">
      <div class="min-w-0">
        <p class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Member</p>
        <button type="button" class="flex min-h-10 w-full items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-2.5 text-left text-sm font-medium text-white hover:bg-zinc-800 touch:min-h-11" :aria-expanded="picking" @click="picking = !picking">
          <AppAvatar v-if="user" :src="user.avatar_url" :fallback="user.username" wrapper-class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[10px] font-bold text-indigo-400" image-class="h-full w-full rounded-full object-cover" />
          <span class="min-w-0 flex-1 truncate">{{ user?.username ?? (userId ? 'Former member' : 'Choose a member') }}</span>
          <span class="shrink-0 text-xs text-zinc-400">Change</span>
        </button>
      </div>
      <ChannelSelect v-model="channelId" class="min-w-0" label="Channel" :channels="channels" />
    </div>
    <SubjectPicker v-if="picking" class="mt-3" label="Find a member" :users="chat.users" @pick="pick" />

    <p v-if="error" class="mt-5 text-sm text-rose-300" role="alert">{{ error }}</p>
    <p v-else-if="userId && !reasons" class="mt-5 text-sm text-zinc-500">Loading…</p>
    <template v-else-if="reasons">
      <SearchInput v-model="search" label="Search rights" class="mt-5" />
      <section v-for="section in sections" :key="section.id" class="mt-5">
        <h3 class="mb-1 text-xs font-bold uppercase tracking-wider text-zinc-400">{{ section.label }}</h3>
        <ul><PermissionResult v-for="right in section.rights" :key="right.key" :label="right.label" :granted="right.granted" :reason="right.reason" /></ul>
      </section>
      <p v-if="!sections.length" class="mt-5 text-sm text-zinc-500">No right found.</p>
    </template>
    <template #actions>
      <button type="button" class="rounded-lg bg-zinc-800 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
