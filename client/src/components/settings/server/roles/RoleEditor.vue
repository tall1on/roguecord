<script setup lang="ts">
import { computed, ref } from 'vue'
import { Eye, Trash2 } from 'lucide-vue-next'
import { useChatStore } from '../../../../stores/chat'
import { useRolePreviewStore } from '../../../../stores/rolePreview'
import { serverSettingsSection } from '../../../../ui/settings'
import { groupPermissions } from '../../../../utils/permissionView'
import type { RoleForm } from '../../../../utils/roleForm'
import { isAdminRoleKey, isAllUsersRoleKey, type ServerPermission } from '../../../../utils/serverPermissions'
import SearchInput from '../../../common/SearchInput.vue'
import { useServerSettingsForm } from '../serverSettingsForm'
import RoleMentionToggle from '../RoleMentionToggle.vue'
import RoleMembers from './RoleMembers.vue'

/** `role` is part of the shared settings form, so changes wait for its Save button. */
const props = defineProps<{ role: RoleForm; editable: boolean }>()
const emit = defineEmits<{ deleted: [] }>()

const chat = useChatStore()
const settings = useServerSettingsForm()
const preview = useRolePreviewStore()
const isAdmin = computed(() => isAdminRoleKey(props.role.key))
const isEveryone = computed(() => isAllUsersRoleKey(props.role.key))
const tab = ref<'rights' | 'members'>('rights')
const search = ref('')
const groups = computed(() => groupPermissions(search.value))

const edit = (changes: Partial<RoleForm>) => { Object.assign(settings.form.value.roles.find(({ id }) => id === props.role.id)!, changes) }
const setColor = (event: Event) => {
  const input = event.target as HTMLInputElement
  const color = input.value.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(color)) edit({ color })
  else input.value = props.role.color
}
const has = (permission: ServerPermission) => isAdmin.value || props.role.permissions.includes(permission)
const mayToggle = (permission: ServerPermission) => props.editable && chat.currentUserHasPermission(permission)
const toggle = (permission: ServerPermission) => {
  if (mayToggle(permission)) edit({ permissions: chat.serverPermissionKeys.filter((key) => key === permission ? !has(key) : has(key)) })
}

const remove = () => {
  if (!confirm(`Delete role "${props.role.name}"? Members will lose this role.`)) return
  settings.deleteRole(props.role.id)
  emit('deleted')
}
const viewAs = () => {
  if (settings.hasUnsavedChanges.value && !confirm('Leave the settings without saving your changes?')) return
  preview.view([props.role.id])
  serverSettingsSection.value = null
}

const labelClass = 'mb-2 block text-xs font-bold uppercase tracking-wider text-zinc-400'
const inputClass = 'min-h-10 rounded-lg border border-white/10 bg-zinc-950 px-2.5 text-sm font-medium text-white focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 disabled:cursor-not-allowed disabled:opacity-60 touch:min-h-11'
const buttonClass = 'inline-flex min-h-9 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-medium transition-colors touch:min-h-11'
</script>

<template>
  <div class="rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4">
    <div class="flex flex-wrap items-center gap-2">
      <h4 class="mr-auto min-w-0 break-words text-lg font-semibold text-white">{{ role.name || role.key }}</h4>
      <button v-if="!isAdmin && chat.hasChannelPermissions" type="button" :class="buttonClass" class="text-zinc-200 hover:bg-zinc-800" @click="viewAs"><Eye class="h-4 w-4" />View server as this role</button>
      <button v-if="role.isDeletable && editable" type="button" :class="buttonClass" class="text-rose-300 hover:bg-rose-400/10" @click="remove"><Trash2 class="h-4 w-4" />Delete</button>
    </div>
    <p v-if="isAdmin" class="mt-2 text-sm text-zinc-400">Admins can do everything. This role cannot be changed.</p>
    <p v-else-if="!editable" class="mt-2 text-sm text-amber-200">This role is not below your highest one, so you cannot change it.</p>

    <div class="mt-5 flex flex-wrap gap-4">
      <label class="min-w-48 flex-1">
        <span :class="labelClass">Name</span>
        <input :value="role.name" type="text" maxlength="64" :placeholder="role.key" class="w-full" :class="inputClass" :disabled="!editable" @input="edit({ name: ($event.target as HTMLInputElement).value })" />
      </label>
      <div>
        <span :class="labelClass">Color</span>
        <div class="flex gap-2">
          <input :value="role.color" type="color" aria-label="Pick a color" class="h-10 w-12 cursor-pointer rounded-lg border border-white/10 bg-zinc-950 disabled:cursor-not-allowed disabled:opacity-60 touch:h-11" :disabled="!editable" @input="setColor" />
          <input :value="role.color" type="text" maxlength="7" aria-label="Color as hex value" class="w-24 font-mono uppercase" :class="inputClass" :disabled="!editable" @change="setColor" />
        </div>
      </div>
    </div>

    <RoleMentionToggle v-if="!isEveryone" class="mt-5" :role-id="role.id" />

    <div class="mt-5 flex gap-1 border-b border-white/5 pb-2">
      <button v-for="entry in (['rights', 'members'] as const)" :key="entry" type="button" class="rounded-lg px-3 py-2 text-sm font-medium transition-colors touch:min-h-11" :class="tab === entry ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'" :aria-pressed="tab === entry" @click="tab = entry">{{ entry === 'rights' ? 'Rights' : 'Members' }}</button>
    </div>

    <div v-if="tab === 'rights'" class="mt-4">
      <SearchInput v-model="search" label="Search rights" />
      <section v-for="group in groups" :key="group.category" class="mt-5">
        <h5 class="text-xs font-bold uppercase tracking-wider text-zinc-400">{{ group.label }}</h5>
        <label
          v-for="permission in group.permissions"
          :key="permission.key"
          class="flex items-start gap-3 border-b border-white/5 py-3 last:border-0"
          :class="mayToggle(permission.key) ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'"
          :title="editable && !mayToggle(permission.key) ? 'You do not have this right yourself' : undefined"
        >
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-semibold text-zinc-100">{{ permission.label }}</span>
            <span class="mt-0.5 block text-xs leading-5 text-zinc-500">{{ permission.description }}</span>
          </span>
          <input type="checkbox" role="switch" class="peer sr-only" :checked="has(permission.key)" :disabled="!mayToggle(permission.key)" @change="toggle(permission.key)" />
          <span class="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-zinc-700 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-indigo-500 peer-checked:after:translate-x-4 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-400" aria-hidden="true"></span>
        </label>
      </section>
      <p v-if="!groups.length" class="mt-5 text-sm text-zinc-500">No right found.</p>
    </div>
    <p v-else-if="isEveryone" class="mt-4 text-sm text-zinc-400">Every member has this role.</p>
    <RoleMembers v-else class="mt-4" :role-id="role.id" />
  </div>
</template>
