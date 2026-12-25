<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, X } from 'lucide-vue-next'
import { useChatStore, type User } from '../../../../stores/chat'
import AppAvatar from '../../../common/AppAvatar.vue'
import SearchInput from '../../../common/SearchInput.vue'
import SubjectPicker from '../../../common/SubjectPicker.vue'
import { useServerSettingsForm } from '../serverSettingsForm'

/** Who has a role. Changes apply at once, unlike the rest of the page. */
const props = defineProps<{ roleId: string }>()

const MAX_SHOWN = 100

const chat = useChatStore()
const { saveError } = useServerSettingsForm()
const search = ref('')
const adding = ref(false)
const busy = ref(false)

const hasRole = (user: User) => chat.resolveUserServerRoles(user).some((role) => role.id === props.roleId)
const mayAssign = computed(() => chat.getAssignableRoles().some((role) => role.id === props.roleId))
const mayChange = (user: User) => chat.canManageTargetUser(user, 'manage_roles')
const members = computed(() => chat.users.filter(hasRole).sort((a, b) => a.username.localeCompare(b.username)))
const matches = computed(() => {
  const text = search.value.trim().toLowerCase()
  return members.value.filter((user) => user.username.toLowerCase().includes(text))
})
const candidates = computed(() => chat.users.filter((user) => !hasRole(user) && mayChange(user)))

const setRole = async (userId: string, wanted: boolean) => {
  const user = chat.users.find(({ id }) => id === userId)
  const serverId = chat.server?.id
  if (!user || !serverId || busy.value) return
  const others = (user.role_ids ?? []).filter((id) => id !== props.roleId)
  busy.value = true
  saveError.value = null
  try {
    await chat.assignMemberRoles(serverId, userId, wanted ? [...others, props.roleId] : others)
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : 'Could not change the roles'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center gap-3">
      <SearchInput v-model="search" label="Search members" class="min-w-40 flex-1" />
      <button v-if="mayAssign" type="button" class="inline-flex min-h-9 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 touch:min-h-11" :aria-expanded="adding" @click="adding = !adding"><component :is="adding ? X : Plus" class="h-4 w-4" />{{ adding ? 'Done' : 'Add members' }}</button>
    </div>
    <SubjectPicker v-if="adding" class="mt-3" label="Find a member to add" :users="candidates" @pick="setRole($event.id, true)" />
    <p class="mt-3 text-xs text-zinc-500">{{ members.length }} {{ members.length === 1 ? 'member' : 'members' }}. Changes here apply at once.</p>
    <ul class="mt-2">
      <li v-for="user in matches.slice(0, MAX_SHOWN)" :key="user.id" class="flex min-h-11 items-center gap-3 border-b border-white/5 last:border-0">
        <AppAvatar :src="user.avatar_url" :fallback="user.username" wrapper-class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[11px] font-bold text-indigo-400" image-class="h-full w-full rounded-full object-cover" />
        <span class="min-w-0 flex-1 truncate text-sm font-medium text-zinc-200">{{ user.username }}</span>
        <button v-if="mayAssign && mayChange(user)" type="button" class="min-h-8 rounded-lg px-3 text-sm text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50 touch:min-h-11" :disabled="busy" :aria-label="`Remove ${user.username} from this role`" @click="setRole(user.id, false)">Remove</button>
      </li>
    </ul>
    <p v-if="matches.length > MAX_SHOWN" class="mt-2 text-xs text-zinc-500">{{ matches.length - MAX_SHOWN }} more. Type a name to find them.</p>
    <p v-else-if="!matches.length" class="mt-2 text-sm text-zinc-500">Nobody found.</p>
  </div>
</template>
