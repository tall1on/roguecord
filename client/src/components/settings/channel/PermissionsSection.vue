<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Lock, LockOpen, Plus, ShieldQuestion, Trash2, X } from 'lucide-vue-next'
import { useChatStore } from '../../../stores/chat'
import { openExplainPermissions } from '../../../ui/channelDialogs'
import {
  describeReason, explainInherited, groupPermissions, NO_RULES, relevantPermissions, ruleState, sameRules, withRule,
  type Rules, type RuleState, type RuleSubject, type RuleTarget
} from '../../../utils/permissionView'
import { getRolePosition, isAdminRoleKey, isAllUsersRoleKey, type PermissionOverride, type ServerPermission } from '../../../utils/serverPermissions'
import AppAvatar from '../../common/AppAvatar.vue'
import SearchInput from '../../common/SearchInput.vue'
import SubjectPicker from '../../common/SubjectPicker.vue'
import type { ChannelSettingsTarget } from '../channelSections'
import SaveBar from '../SaveBar.vue'
import SplitPane from '../SplitPane.vue'
import PermissionRule from './PermissionRule.vue'

const props = defineProps<{ target: ChannelSettingsTarget }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()

const chat = useChatStore()
const channel = computed(() => props.target.type === 'channel' ? chat.channels.find(({ id }) => id === props.target.id) : undefined)
const category = computed(() => chat.categories.find(({ id }) => id === (channel.value ? channel.value.category_id : props.target.id)))
const place = computed<RuleTarget>(() => ({ ...props.target, categoryId: channel.value?.category_id ?? null }))
const everyone = computed(() => chat.serverRoles.find((role) => isAllUsersRoleKey(role.key)))

const keyOf = (subject: RuleSubject) => `${subject.type}:${subject.id}`
/** What the server has stored for this place, and for the category around it. */
const stored = ref<PermissionOverride[] | null>(null)
const inherited = ref<PermissionOverride[]>([])
const drafts = ref(new Map<string, { subject: RuleSubject; rules: Rules }>())
const selectedKey = ref('')
const detailsOpen = ref(false)
const adding = ref(false)
const search = ref('')
const busy = ref(false)
const saved = ref(false)
const error = ref('')

const storedRules = (key: string): Rules => stored.value?.find((entry) => `${entry.subject_type}:${entry.subject_id}` === key) ?? NO_RULES
const rulesOf = (key: string): Rules => drafts.value.get(key)?.rules ?? storedRules(key)
const changedDrafts = computed(() => [...drafts.value].filter(([key, { rules }]) => !sameRules(rules, storedRules(key))))
const isDirty = computed(() => changedDrafts.value.length > 0)
watch(isDirty, (value) => {
  if (value) saved.value = false
  emit('dirty', value)
})

/** Sends something that is answered with the overrides of this place. */
const request = async (type: string, payload: object = {}) => {
  const { type: target_type, id: target_id } = props.target
  const answer = await chat.request(type, { target_type, target_id, ...payload }, (message) =>
    message.type === 'permission_overrides' && message.payload.target_id === target_id ? message.payload : null)
  stored.value = answer.overrides
  inherited.value = answer.inherited ?? []
}

const run = async (task: () => Promise<void>) => {
  if (busy.value) return
  busy.value = true
  saved.value = false
  error.value = ''
  try {
    await task()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'The server could not do that'
  } finally {
    busy.value = false
  }
}

// Moving the channel changes what it inherits.
watch(() => channel.value?.category_id, () => run(() => request('get_permission_overrides')), { immediate: true })

const myPosition = computed(() => chat.getUserHighestRolePosition(chat.currentUser))
const mayChange = ({ type, id }: RuleSubject) => {
  if (chat.currentUserIsAdmin) return true
  if (type === 'member') return id !== chat.currentUser?.id && chat.getUserHighestRolePosition(chat.users.find((user) => user.id === id)) < myPosition.value
  const role = chat.serverRoles.find((entry) => entry.id === id)
  return !!role && getRolePosition(role) < myPosition.value
}
const iHave = (permission: ServerPermission) => props.target.type === 'channel'
  ? chat.canInChannel(props.target.id, permission)
  : chat.canInCategory(props.target.id, permission)

const describeSubject = (subject: RuleSubject) => {
  const key = keyOf(subject)
  if (subject.type === 'role') {
    const role = chat.serverRoles.find(({ id }) => id === subject.id)
    const isEveryone = isAllUsersRoleKey(role?.key)
    return { key, subject, name: role ? `${role.name}${isEveryone ? ' (everyone)' : ''}` : 'Deleted role', color: role?.color || '#71717a', user: undefined, order: isEveryone ? Infinity : role?.position ?? 0 }
  }
  const user = chat.users.find(({ id }) => id === subject.id)
  return { key, subject, name: user?.username ?? 'Former member', color: '', user, order: -1 }
}
const subjects = computed(() => {
  const list = new Map<string, RuleSubject>()
  if (everyone.value) list.set(`role:${everyone.value.id}`, { type: 'role', id: everyone.value.id })
  for (const { subject_type: type, subject_id: id } of stored.value ?? []) list.set(`${type}:${id}`, { type, id })
  for (const [key, { subject }] of drafts.value) list.set(key, subject)
  return [...list.values()].map(describeSubject).sort((a, b) => b.order - a.order || a.name.localeCompare(b.name))
})
const selected = computed(() => subjects.value.find(({ key }) => key === selectedKey.value) ?? subjects.value[0])
const isEveryoneSelected = computed(() => selected.value?.subject.id === everyone.value?.id)
const changedKeys = computed(() => new Set(changedDrafts.value.map(([key]) => key)))

const candidates = computed(() => {
  const known = new Set(subjects.value.map(({ key }) => key))
  return {
    roles: chat.serverRoles.filter((role) => !isAdminRoleKey(role.key) && !known.has(`role:${role.id}`) && mayChange({ type: 'role', id: role.id })).reverse(),
    users: chat.users.filter((user) => !known.has(`member:${user.id}`) && mayChange({ type: 'member', id: user.id }) && !chat.userIsAdmin(user))
  }
})

const setRules = (subject: RuleSubject, rules: Rules) => {
  drafts.value = new Map(drafts.value).set(keyOf(subject), { subject, rules })
}
const select = (key: string) => {
  selectedKey.value = key
  detailsOpen.value = true
}
const add = (subject: RuleSubject) => {
  adding.value = false
  // Whoever is added to something private is usually meant to get in.
  setRules(subject, isPrivate.value ? withRule(NO_RULES, 'view_channel', 'allow') : NO_RULES)
  select(keyOf(subject))
}
const change = (permission: ServerPermission, state: RuleState) => {
  if (selected.value) setRules(selected.value.subject, withRule(rulesOf(selected.value.key), permission, state))
}
const clearSelected = () => {
  const { key, subject } = selected.value!
  if (storedRules(key) === NO_RULES) {
    drafts.value = new Map([...drafts.value].filter(([entry]) => entry !== key))
    detailsOpen.value = false
  } else setRules(subject, NO_RULES)
}
const discard = () => {
  drafts.value = new Map()
  error.value = ''
}

/** The rules of this place as they would be after saving. */
const draftOverrides = computed<PermissionOverride[]>(() => [
  ...inherited.value,
  ...subjects.value.map(({ key, subject }) => ({
    target_type: props.target.type, target_id: props.target.id, subject_type: subject.type, subject_id: subject.id, ...rulesOf(key)
  }))
])
const reasonNames = computed(() => ({
  role: (id: string) => chat.serverRoles.find((role) => role.id === id)?.name ?? 'deleted role',
  category: category.value?.name ?? '',
  channel: channel.value?.name ?? ''
}))
const inheritedReasons = computed(() => {
  const subject = selected.value?.subject
  if (!subject) return new Map()
  return explainInherited({
    subject,
    target: place.value,
    roles: subject.type === 'member' ? chat.resolveUserServerRoles(chat.users.find(({ id }) => id === subject.id)) : chat.serverRoles,
    overrides: draftOverrides.value
  })
})

const groups = computed(() => {
  // A rule from another client can concern something that has no meaning here. It still has to be removable.
  const rules = selected.value ? rulesOf(selected.value.key) : NO_RULES
  const relevant = new Set([...relevantPermissions(channel.value?.type), ...rules.allow, ...rules.deny])
  return groupPermissions(search.value, [...relevant]).map((group) => ({
    ...group,
    permissions: group.permissions.map((permission) => {
      const reason = inheritedReasons.value.get(permission.key)
      return {
        permission,
        state: ruleState(rules, permission.key),
        changed: ruleState(rules, permission.key) !== ruleState(storedRules(selected.value!.key), permission.key),
        inherited: { granted: reason?.granted === true, reason: reason ? describeReason(reason, reasonNames.value) : '' },
        locked: mayChange(selected.value!.subject) && !iHave(permission.key) ? 'You do not have this right here yourself.' : ''
      }
    })
  }))
})
const selectedLocked = computed(() => selected.value && !mayChange(selected.value.subject)
  ? selected.value.subject.id === chat.currentUser?.id ? 'You cannot change your own rights.' : 'You can only change roles and members below your highest role.'
  : '')

const isPrivate = computed(() => {
  if (!stored.value || !everyone.value) return false
  const visible = explainInherited({
    // Nobody has this rule, so nothing is left out.
    subject: { type: 'role', id: '' },
    target: place.value, roles: chat.serverRoles, overrides: [...inherited.value, ...stored.value]
  })
  return !visible.get('view_channel')?.granted
})
const mayTogglePrivate = computed(() => !!everyone.value && mayChange({ type: 'role', id: everyone.value.id }))
const differs = computed(() => !!channel.value?.category_id && !!stored.value?.length)
const noun = computed(() => props.target.type)

const togglePrivate = () => run(() => request('set_private', { private: !isPrivate.value }))
const syncWithCategory = () => {
  if (!confirm(`Remove all permissions set in this channel, so that only those of the category ${category.value?.name} apply?`)) return
  void run(() => request('sync_permission_overrides', { channel_id: props.target.id }))
}

const save = () => run(async () => {
  // Everybody last: until then, nobody should lose more than they do in the end.
  const everyoneKey = `role:${everyone.value?.id}`
  const pending = [...changedDrafts.value].sort(([a], [b]) => Number(a === everyoneKey) - Number(b === everyoneKey))
  for (const [key, { subject, rules }] of pending) {
    try {
      await request('set_permission_override', { subject_type: subject.type, subject_id: subject.id, allow: rules.allow, deny: rules.deny })
    } catch (reason) {
      select(key)
      throw new Error(`${describeSubject(subject).name}: ${reason instanceof Error ? reason.message : 'not saved'}`)
    }
    drafts.value = new Map([...drafts.value].filter(([entry]) => entry !== key))
  }
  saved.value = true
})

const buttonClass = 'inline-flex min-h-9 shrink-0 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 touch:min-h-11'
</script>

<template>
  <p v-if="!stored" class="text-sm" :class="error ? 'text-rose-300' : 'text-zinc-500'">{{ error || 'Loading…' }}</p>
  <div v-else class="space-y-4">
    <div class="flex flex-wrap items-center gap-3 rounded-xl border border-white/5 bg-zinc-900 p-4">
      <component :is="isPrivate ? Lock : LockOpen" class="h-5 w-5 shrink-0" :class="isPrivate ? 'text-amber-300' : 'text-zinc-400'" />
      <div class="min-w-48 flex-1">
        <p class="text-sm font-semibold text-white">{{ isPrivate ? `Private ${noun}` : `Open ${noun}` }}</p>
        <p class="mt-0.5 text-xs leading-5 text-zinc-400">{{ isPrivate ? 'Only admins and the roles and members that are allowed to view it can see it.' : 'Everyone can see it, unless a role or member is denied to view it.' }}</p>
      </div>
      <button type="button" :class="buttonClass" :disabled="busy || isDirty || !mayTogglePrivate" :title="isDirty ? 'Save or discard your changes first' : undefined" @click="togglePrivate">{{ isPrivate ? 'Open for everyone' : 'Make private' }}</button>
    </div>

    <div v-if="differs" class="flex flex-wrap items-center gap-3 rounded-xl border border-amber-400/20 bg-amber-400/5 p-4">
      <p class="min-w-48 flex-1 text-sm text-amber-100">This channel has permissions of its own, which win over those of the category {{ category?.name }}.</p>
      <button type="button" :class="buttonClass" :disabled="busy || isDirty" :title="isDirty ? 'Save or discard your changes first' : undefined" @click="syncWithCategory">Sync with category</button>
    </div>
    <p v-else-if="channel?.category_id" class="text-sm text-zinc-400">This channel follows the permissions of the category {{ category?.name }}.</p>
    <p v-else-if="!channel" class="text-sm text-zinc-400">These permissions apply to all channels in this category, except where a channel sets its own.</p>

    <SplitPane :open="detailsOpen" back-label="Roles and members" @back="detailsOpen = false">
      <template #list>
        <div class="mb-2 flex items-center justify-between gap-2">
          <h3 class="text-xs font-bold uppercase tracking-wider text-zinc-400">Roles and members</h3>
          <button type="button" class="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white touch:h-11 touch:w-11" :aria-label="adding ? 'Stop adding' : 'Add a role or member'" :title="adding ? 'Stop adding' : 'Add a role or member'" @click="adding = !adding"><component :is="adding ? X : Plus" class="h-4 w-4" /></button>
        </div>
        <SubjectPicker v-if="adding" class="mb-3" label="Role or member" :roles="candidates.roles" :users="candidates.users" @pick="add" />
        <ul class="space-y-0.5">
          <li v-for="entry in subjects" :key="entry.key">
            <button
              type="button"
              class="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm font-medium transition-colors touch:min-h-11"
              :class="selected?.key === entry.key ? 'bg-zinc-800 text-white phone:bg-transparent' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
              :aria-current="selected?.key === entry.key ? 'true' : undefined"
              @click="select(entry.key)"
            >
              <AppAvatar v-if="entry.subject.type === 'member'" :src="entry.user?.avatar_url" :fallback="entry.name" wrapper-class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[9px] font-bold text-indigo-400" image-class="h-full w-full rounded-full object-cover" />
              <span v-else class="mx-1 h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: entry.color }"></span>
              <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
              <span v-if="changedKeys.has(entry.key)" class="text-amber-300" title="Not saved yet" aria-label="not saved yet">•</span>
            </button>
          </li>
        </ul>
        <button v-if="channel" type="button" class="mt-4" :class="buttonClass" @click="openExplainPermissions({ channelId: channel.id })"><ShieldQuestion class="h-4 w-4 shrink-0" />Check a member</button>
      </template>

      <template v-if="selected">
        <div class="mb-3 flex flex-wrap items-center gap-3">
          <h3 class="min-w-0 flex-1 break-words text-base font-semibold text-white">{{ selected.name }}</h3>
          <button v-if="!selectedLocked && !isEveryoneSelected" type="button" :class="buttonClass" :disabled="busy" @click="clearSelected"><Trash2 class="h-4 w-4" />Remove</button>
        </div>
        <p v-if="selectedLocked" class="mb-3 rounded-lg border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-sm text-amber-100">{{ selectedLocked }}</p>
        <SearchInput v-model="search" label="Search rights" class="mb-4" />
        <fieldset :disabled="!!selectedLocked || busy" class="space-y-5" :class="selectedLocked ? 'opacity-60' : ''">
          <legend class="sr-only">Rights of {{ selected.name }}</legend>
          <section v-for="group in groups" :key="group.category">
            <h4 class="text-xs font-bold uppercase tracking-wider text-zinc-400">{{ group.label }}</h4>
            <PermissionRule v-for="entry in group.permissions" :key="`${selected.key} ${entry.permission.key}`" v-bind="entry" @change="change(entry.permission.key, $event)" />
          </section>
        </fieldset>
        <p v-if="!groups.length" class="text-sm text-zinc-500">No right found.</p>
      </template>
    </SplitPane>
    <SaveBar :dirty="isDirty" :saving="busy" :saved="saved" :error="error" @save="save" @discard="discard" />
  </div>
</template>
