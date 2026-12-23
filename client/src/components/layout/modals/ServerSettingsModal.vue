<script setup lang="ts">
import { computed, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { useChatStore, type ServerPermission, type ServerStorageSettings } from '../../../stores/chat'

type ServerSettingsNavItem = {
  id: string
  label: string
}

type ServerSettingsNavGroup = {
  id: string
  label: string
  expanded: boolean
  items: ServerSettingsNavItem[]
}

const visible = defineModel<boolean>('visible', { required: true })
const form = defineModel<{
  title: string
  rulesChannelId: string
  welcomeChannelId: string
    roles: Array<{
    id: string
    key: string
    name: string
    color: string
    permissions: ServerPermission[]
    isDefault: boolean
    isDeletable: boolean
    position: number
  }>
  storage: {
    storageType: 'data_dir' | 's3'
    provider: 'generic_s3' | 'cloudflare_r2'
    providerUrl: string
    endpoint: string
    region: string
    bucket: string
    accessKey: string
    secretKey: string
    prefix: string
    hasAccessKey: boolean
    hasSecretKey: boolean
    status: 'data_dir' | 's3'
    lastError: string | null
  }
}>('form', { required: true })

const props = defineProps<{
  activeSection: string
  navGroups: ServerSettingsNavGroup[]
  saveDisabled: boolean
  saveLabel: string
  hasUnsavedChanges: boolean
  s3TestState: 'idle' | 'testing' | 'success' | 'error'
  s3TestMessage: string | null
  saveMessage: string | null
  saveError: string | null
  storageSettings: ServerStorageSettings
  storageLocked: boolean
  iconPreviewUrl: string | null
  iconError: string | null
  canRemoveIcon: boolean
  canManageGeneralSettings: boolean
  canManageStorageSettings: boolean
  canManageRoles: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-group', groupId: string): void
  (e: 'select-section', sectionId: string): void
  (e: 'test-storage'): void
  (e: 'select-icon', file: File): void
  (e: 'remove-icon'): void
  (e: 'create-role', payload: { name: string; color: string | null; permissions: ServerPermission[] }): void
  (e: 'delete-role', roleId: string): void
  (e: 'move-role', payload: { roleId: string; direction: 'up' | 'down' }): void
  (e: 'save'): void
}>()

const chatStore = useChatStore()
const textChannels = computed(() => chatStore.activeServerChannels.filter((c) => c.type === 'text'))
const newRoleName = ref('')
const newRoleColor = ref('#9ca3af')
const newRoleError = ref<string | null>(null)
const roleList = computed(() => [...form.value.roles].sort((left, right) => right.position - left.position || left.name.localeCompare(right.name)))
const permissionGroups = computed(() => Object.entries(chatStore.serverPermissionCategoryLabels).map(([category, label]) => ({
  category,
  label,
  permissions: chatStore.serverPermissionMetadata.filter((permission) => permission.category === category)
})))
const rolePreviewStyle = (color: string) => ({
  backgroundColor: color || '#9ca3af'
})
const getRoleById = (roleId: string) => form.value.roles.find((role) => role.id === roleId) || null
const getServerRoleById = (roleId: string) => chatStore.serverRoles.find((role) => role.id === roleId) || null
const isAdminRole = (role: { key: string }) => role.key === 'admin'
const isAllUsersRole = (role: { key: string }) => role.key === 'all_users'
const canEditRole = (role: { id: string; key: string }) => props.canManageRoles && chatStore.canManageServerRole(getServerRoleById(role.id))
const canDeleteRole = (role: { id: string; key: string; isDeletable: boolean }) => role.isDeletable && canEditRole(role)
const rolePermissionIsEnabled = (role: { key: string; permissions: ServerPermission[] }, permission: ServerPermission) => {
  return isAdminRole(role) || role.permissions.includes(permission)
}
const canToggleRolePermission = (role: { id: string; key: string }, permission: ServerPermission) => {
  return canEditRole(role) && chatStore.currentUserHasPermission(permission)
}
const toggleRolePermission = (roleId: string, permission: ServerPermission) => {
  const role = getRoleById(roleId)
  if (!role || !canToggleRolePermission(role, permission)) return

  const permissions = new Set(role.permissions)
  if (permissions.has(permission)) {
    permissions.delete(permission)
  } else {
    permissions.add(permission)
  }
  role.permissions = chatStore.serverPermissionKeys.filter((entry) => permissions.has(entry))
}
const createRole = () => {
  if (!props.canManageRoles) return

  const name = newRoleName.value.trim()
  if (!name) {
    newRoleError.value = 'Role name is required.'
    return
  }

  const color = /^#([0-9a-fA-F]{6})$/.test(newRoleColor.value.trim()) ? newRoleColor.value.trim().toLowerCase() : null
  emit('create-role', { name, color, permissions: [] })
  newRoleName.value = ''
  newRoleColor.value = '#9ca3af'
  newRoleError.value = null
}
const deleteRole = (roleId: string) => {
  const role = getRoleById(roleId)
  if (!role || !canDeleteRole(role)) return
  if (!window.confirm(`Delete role "${role.name}"? Members will lose this role.`)) return
  emit('delete-role', roleId)
}
const canMoveRole = (role: { id: string; key: string; isDefault: boolean }, direction: 'up' | 'down') => {
  if (!canEditRole(role) || role.isDefault) return false
  const customRoles = roleList.value.filter((entry) => !entry.isDefault && !isAdminRole(entry) && !isAllUsersRole(entry))
  const currentIndex = customRoles.findIndex((entry) => entry.id === role.id)
  const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
  const targetRole = customRoles[targetIndex]
  return Boolean(targetRole && chatStore.canManageServerRole(getServerRoleById(targetRole.id)))
}
const moveRole = (roleId: string, direction: 'up' | 'down') => {
  const role = getRoleById(roleId)
  if (!role || !canMoveRole(role, direction)) return
  emit('move-role', { roleId, direction })
}
const storageStatusLabel = computed(() => {
  if (form.value.storage.status === 's3') {
    return props.storageSettings.s3.provider === 'cloudflare_r2' ? 'Cloudflare R2 enabled' : 'Generic S3 enabled'
  }

  return 'data-dir enabled'
})
const isS3Selected = computed(() => form.value.storage.storageType === 's3')
const isCloudflareR2Selected = computed(() => isS3Selected.value && form.value.storage.provider === 'cloudflare_r2')
const migration = computed(() => props.storageSettings.migration)
const migrationVisible = computed(() => migration.value.status === 'running' || migration.value.status === 'failed')
const migrationProgressPercent = computed(() => {
  if (migration.value.total <= 0) {
    return 0
  }

  return Math.min(100, Math.max(0, Math.round((migration.value.done / migration.value.total) * 100)))
})
const migrationStatusLabel = computed(() => {
  if (migration.value.status === 'running') {
    return 'Migration in progress'
  }

  if (migration.value.status === 'failed') {
    return 'Migration failed'
  }

  return 'Migration idle'
})
const migrationStatusTone = computed(() => {
  if (migration.value.status === 'failed') {
    return 'border-rose-400/20 bg-rose-400/10'
  }

  return 'border-amber-400/20 bg-amber-400/10'
})
const migrationTargetLabel = computed(() => {
  if (migration.value.target === 's3') {
    return props.storageSettings.s3.provider === 'cloudflare_r2' ? 'Cloudflare R2' : 'S3-compatible storage'
  }

  if (migration.value.target === 'data_dir') {
    return 'data-dir'
  }

  return 'Unknown'
})
const storageLockMessage = computed(() => {
  if (props.storageSettings.migration.status === 'running') {
    return 'Storage mode is switching. Save is disabled until the migration finishes.'
  }

  if (props.storageLocked) {
    return 'Storage change is being applied. Wait for migration status before saving again.'
  }

  return null
})
const iconFileInput = ref<HTMLInputElement | null>(null)

const openIconPicker = () => {
  iconFileInput.value?.click()
}

const onIconInputChange = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) {
    return
  }
  emit('select-icon', file)
  target.value = ''
}
</script>

<template>
  <div v-if="visible" class="fixed inset-0 z-50 bg-black/80 backdrop-blur-[2px] p-2 sm:p-4 flex items-center justify-center phone-sheet">
    <div class="bg-zinc-950 border border-white/5 w-full h-full sm:h-[95vh] phone:h-full max-w-[1400px] mx-auto rounded-2xl phone:rounded-none phone:border-0 shadow-2xl overflow-hidden flex flex-col md:flex-row phone:flex-col">
      <div class="contents phone:flex phone:shrink-0 phone:items-center phone:gap-1 phone:border-b phone:border-white/5 phone:bg-zinc-900 phone:pr-2">
      <aside class="w-full md:w-72 md:min-w-72 phone:w-auto phone:min-w-0 phone:flex-1 bg-zinc-900 border-b md:border-b-0 md:border-r phone:border-0 border-white/5 p-4 phone:p-2 overflow-y-auto phone:overflow-x-auto phone:[scrollbar-width:none] custom-scrollbar flex flex-col gap-1">
        <h2 class="phone:hidden text-xs font-bold text-zinc-400 uppercase tracking-widest mb-3 px-2">Server Settings</h2>

        <nav class="space-y-3">
          <div v-for="group in navGroups" :key="group.id" class="space-y-1">
            <button
              class="phone:hidden w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-bold text-zinc-400 uppercase tracking-wider hover:text-zinc-200 transition-colors"
              @click="emit('toggle-group', group.id)"
            >
              <span>{{ group.label }}</span>
              <span class="text-[10px]">{{ group.expanded ? '▼' : '▶' }}</span>
            </button>

            <div v-if="group.expanded" class="space-y-0.5 mt-1 phone:m-0 phone:flex phone:gap-1 phone:space-y-0">
              <button
                v-for="item in group.items"
                :key="item.id"
                class="w-full phone:w-auto phone:shrink-0 text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-all duration-200"
                :class="activeSection === item.id ? 'bg-zinc-800 text-white shadow-xs' : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'"
                @click="emit('select-section', item.id)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>
        </nav>
      </aside>
      <button type="button" class="hidden phone:grid h-11 w-11 shrink-0 place-items-center rounded-xl text-zinc-300 hover:bg-zinc-800" aria-label="Close server settings" @click="visible = false"><X class="h-5 w-5" /></button>
      </div>

      <div class="flex-1 flex flex-col min-w-0 min-h-0 bg-zinc-950/50 relative">
        <div class="phone:hidden absolute top-6 right-6 z-10">
          <button class="w-8 h-8 flex items-center justify-center rounded-full border border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-white hover:border-zinc-700 transition-all duration-200" @click="visible = false">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>

        <div class="px-8 pt-8 pb-4 phone:px-4 phone:pt-4 phone:pb-2">
          <h3 class="text-2xl font-bold text-white tracking-tight">
            {{ activeSection === 'general-settings' ? 'Server Overview' : activeSection === 'role-settings' ? 'Role Management' : activeSection === 'storage-settings' ? 'Storage Settings' : 'Server Settings' }}
          </h3>
        </div>

        <div class="flex-1 overflow-y-auto custom-scrollbar px-8 phone:px-4 py-2">
          <div v-if="activeSection === 'general-settings'" class="space-y-6 max-w-3xl">
            <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
              <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Server Icon</label>
              <div class="flex items-center gap-4">
                <div class="w-16 h-16 rounded-2xl bg-zinc-950 border border-white/10 overflow-hidden flex items-center justify-center text-white font-bold text-xl">
                  <img v-if="iconPreviewUrl" :src="iconPreviewUrl" alt="Server icon preview" class="w-full h-full object-cover" />
                  <span v-else>{{ (form.title || chatStore.server?.title || chatStore.server?.name || 'S').charAt(0).toUpperCase() }}</span>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                  <input
                    ref="iconFileInput"
                    type="file"
                    accept="image/*"
                    class="hidden"
                    @change="onIconInputChange"
                  />
                  <button
                    type="button"
                    class="bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
                    @click="openIconPicker"
                  >
                    Upload Icon
                  </button>
                  <button
                    type="button"
                    class="bg-zinc-700 hover:bg-zinc-600 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    :disabled="!canRemoveIcon"
                    @click="emit('remove-icon')"
                  >
                    Remove
                  </button>
                </div>
              </div>
              <p class="text-zinc-500 text-xs mt-2">Upload a square image for best results. PNG, JPG, and WEBP are supported.</p>
              <p v-if="iconError" class="text-rose-300 text-xs mt-2">{{ iconError }}</p>
            </div>

            <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
              <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Server Title</label>
              <input
                v-model="form.title"
                type="text"
                class="w-full bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-medium"
                placeholder="My Server"
              />
              <p class="text-zinc-500 text-xs mt-2">This title is shown across the UI for this server.</p>
            </div>

            <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-5">
              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Rules or guidelines channel</label>
                <div class="relative">
                  <select
                    v-model="form.rulesChannelId"
                    class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
                  >
                    <option value="">None</option>
                    <option
                      v-for="channel in textChannels"
                      :key="channel.id"
                      :value="channel.id"
                    >
                      # {{ channel.name }}
                    </option>
                  </select>
                  <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                  </div>
                </div>
                <p class="text-zinc-500 text-xs mt-2">Select a channel where members can read the server rules.</p>
              </div>

              <div class="pt-5 border-t border-white/5">
                <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Welcome Channel</label>
                <div class="relative">
                  <select
                    v-model="form.welcomeChannelId"
                    class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
                  >
                    <option value="">None</option>
                    <option
                      v-for="channel in textChannels"
                      :key="channel.id"
                      :value="channel.id"
                    >
                      # {{ channel.name }}
                    </option>
                  </select>
                  <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                  </div>
                </div>
                <p class="text-zinc-500 text-xs mt-2">Select a channel where new members will be welcomed.</p>
              </div>
            </div>
          </div>

          <div v-else-if="activeSection === 'role-settings'" class="space-y-6 max-w-5xl">
            <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
              <div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <p class="text-sm font-semibold text-white">Server roles</p>
                  <p class="mt-1 text-xs text-zinc-500">Larger role positions are higher. <span class="font-semibold text-zinc-300">all users</span> is lowest and never manually assigned; <span class="font-semibold text-zinc-300">admin</span> is protected and always has every permission. You can only edit lower roles.</p>
                </div>
                <div v-if="canManageRoles" class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] lg:min-w-[28rem]">
                  <input
                    v-model="newRoleName"
                    type="text"
                    maxlength="64"
                    class="bg-zinc-950 text-white p-2 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 text-sm font-medium"
                    placeholder="New role name"
                    @keyup.enter="createRole"
                  />
                  <input v-model="newRoleColor" type="color" class="h-10 w-14 bg-zinc-950 rounded-lg border border-white/10 cursor-pointer" />
                  <button type="button" class="bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-2 rounded-lg text-sm font-medium transition-colors" @click="createRole">Create role</button>
                  <p v-if="newRoleError" class="sm:col-span-3 text-xs text-rose-300">{{ newRoleError }}</p>
                </div>
              </div>
            </div>

            <div class="space-y-4">
              <div
                v-for="role in roleList"
                :key="role.id"
                class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-5"
                :class="!canEditRole(role) ? 'opacity-80' : ''"
              >
                <div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div class="flex items-center gap-3 min-w-0">
                    <span class="w-3 h-3 rounded-full border border-white/10 shrink-0" :style="rolePreviewStyle(role.color)" />
                    <div class="min-w-0">
                      <p class="text-sm font-semibold truncate" :style="{ color: role.color || '#e4e4e7' }">{{ role.name || role.key }}</p>
                      <p class="text-xs text-zinc-500">{{ isAdminRole(role) ? 'Protected administrator role' : isAllUsersRole(role) ? 'Base role for everyone' : `Position ${role.position}` }}</p>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2">
                    <span v-if="!role.isDeletable" class="rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">Protected</span>
                    <span v-if="!canEditRole(role) && !isAdminRole(role) && !isAllUsersRole(role)" class="rounded-full border border-amber-400/20 bg-amber-400/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-amber-200">Above your role</span>
                    <button type="button" class="rounded-lg border border-white/10 px-2.5 py-1 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed" :disabled="!canMoveRole(role, 'up')" @click="moveRole(role.id, 'up')">Move up</button>
                    <button type="button" class="rounded-lg border border-white/10 px-2.5 py-1 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed" :disabled="!canMoveRole(role, 'down')" @click="moveRole(role.id, 'down')">Move down</button>
                    <button v-if="role.isDeletable" type="button" class="rounded-lg border border-rose-400/20 px-2.5 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-400/10 disabled:opacity-40 disabled:cursor-not-allowed" :disabled="!canDeleteRole(role)" @click="deleteRole(role.id)">Delete</button>
                  </div>
                </div>

                <div class="grid gap-4 md:grid-cols-[1fr_auto]">
                  <div>
                    <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Display name</label>
                    <input
                      v-model="role.name"
                      type="text"
                      maxlength="64"
                      class="w-full bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-medium disabled:opacity-60 disabled:cursor-not-allowed"
                      :placeholder="role.key"
                      :disabled="!canEditRole(role)"
                    />
                  </div>

                  <div>
                    <label class="block text-xs font-bold text-zinc-400 uppercase tracking-wider mb-2">Color</label>
                    <div class="flex items-center gap-3">
                      <input
                        v-model="role.color"
                        type="color"
                        class="h-11 w-14 bg-zinc-950 rounded-lg border border-white/10 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        :disabled="!canEditRole(role)"
                      />
                      <input
                        v-model="role.color"
                        type="text"
                        maxlength="7"
                        class="w-28 bg-zinc-950 text-white p-2.5 rounded-lg border border-white/10 focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all font-mono text-sm uppercase disabled:opacity-60 disabled:cursor-not-allowed"
                        placeholder="#9CA3AF"
                        :disabled="!canEditRole(role)"
                      />
                    </div>
                  </div>
                </div>

                <div class="space-y-4">
                  <div class="flex items-center justify-between gap-3">
                    <div>
                      <p class="text-xs font-bold text-zinc-400 uppercase tracking-wider">Permissions</p>
                      <p class="mt-1 text-xs text-zinc-500">{{ isAdminRole(role) ? 'Administrator is locked to all rights.' : 'You can only grant permissions you already have.' }}</p>
                    </div>
                    <span v-if="isAdminRole(role)" class="rounded-full bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-indigo-200">All rights</span>
                  </div>

                  <div class="grid gap-4 xl:grid-cols-3">
                    <div v-for="group in permissionGroups" :key="group.category" class="rounded-xl border border-white/5 bg-zinc-950/50 p-4 space-y-3">
                      <p class="text-xs font-bold uppercase tracking-wider text-zinc-300">{{ group.label }}</p>
                      <button
                        v-for="permission in group.permissions"
                        :key="permission.key"
                        type="button"
                        class="w-full rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed"
                        :class="rolePermissionIsEnabled(role, permission.key) ? 'border-indigo-400/30 bg-indigo-500/10' : 'border-white/5 bg-zinc-950/60 hover:bg-zinc-900/80'"
                        :disabled="!canToggleRolePermission(role, permission.key)"
                        @click="toggleRolePermission(role.id, permission.key)"
                      >
                        <div class="flex items-start gap-3">
                          <span class="mt-0.5 flex h-5 w-5 items-center justify-center rounded-sm border text-[11px] font-bold" :class="rolePermissionIsEnabled(role, permission.key) ? 'border-indigo-300 bg-indigo-500 text-white' : 'border-white/10 text-zinc-600'">{{ rolePermissionIsEnabled(role, permission.key) ? '✓' : '' }}</span>
                          <span class="min-w-0">
                            <span class="block text-sm font-semibold text-zinc-100">{{ permission.label }}</span>
                            <span class="mt-1 block text-xs leading-5 text-zinc-500">{{ permission.description }}</span>
                          </span>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="activeSection === 'storage-settings'" class="space-y-6 max-w-3xl">
            <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
              <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Current storage mode</p>
              <p class="mt-1 text-sm" :class="form.storage.status === 's3' ? 'text-emerald-300' : 'text-zinc-200'">
                {{ storageStatusLabel }}
              </p>
              <p class="mt-1 text-xs text-zinc-500">
                Default is data-dir. External storage is only activated after the configuration has been validated successfully.
              </p>
              <p v-if="form.storage.lastError" class="mt-2 text-xs text-rose-300">
                Last storage error: {{ form.storage.lastError }}
              </p>
            </div>

            <div
              v-if="migrationVisible"
              class="rounded-xl border p-5 shadow-xs"
              :class="migrationStatusTone"
            >
              <div class="flex flex-col gap-4">
                <div class="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p class="text-xs font-bold uppercase tracking-wider text-zinc-300">Storage migration</p>
                    <p class="mt-1 text-sm font-semibold text-white">{{ migrationStatusLabel }}</p>
                    <p class="mt-1 text-xs text-zinc-300/80">
                      Target provider: <span class="font-semibold text-white">{{ migrationTargetLabel }}</span>
                    </p>
                  </div>
                  <span class="inline-flex items-center rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-white/90">
                    {{ migration.status }}
                  </span>
                </div>

                <div v-if="migration.total > 0" class="space-y-2">
                  <div class="h-2 w-full overflow-hidden rounded-full border border-white/5 bg-zinc-950/80">
                    <div
                      class="h-full rounded-full transition-all duration-300"
                      :class="migration.status === 'failed' ? 'bg-rose-400' : 'bg-indigo-500'"
                      :style="{ width: `${migrationProgressPercent}%` }"
                    />
                  </div>
                  <div class="flex items-center justify-between text-xs text-zinc-300/80">
                    <span>{{ migration.done }} / {{ migration.total }} processed</span>
                    <span>{{ migrationProgressPercent }}%</span>
                  </div>
                </div>

                <div v-else class="flex items-center gap-3 rounded-lg bg-zinc-950/50 px-3 py-2 text-xs text-zinc-200">
                  <span
                    v-if="migration.status === 'running'"
                    class="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-indigo-400"
                  />
                  <span>{{ migration.status === 'running' ? 'Preparing migration progress…' : 'Migration stopped before progress totals were available.' }}</span>
                </div>

                <p v-if="migration.message" class="text-xs text-zinc-100/90">
                  {{ migration.message }}
                </p>
                <p v-if="migration.status === 'running'" class="text-xs text-zinc-300/80">
                  The storage provider switch is still being applied. Keep using the current status above until migration finishes.
                </p>
              </div>
            </div>

            <div class="flex items-center justify-between max-sm:flex-col max-sm:items-stretch max-sm:gap-3 bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
              <div>
                <p class="text-sm font-semibold text-white">Storage type</p>
                <p class="text-xs text-zinc-500">Choose whether new uploads stay on the local data directory or use an S3-compatible provider.</p>
              </div>
              <div class="relative w-full max-w-xs max-sm:max-w-none">
                <select
                  v-model="form.storage.storageType"
                  class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
                  :disabled="props.storageLocked"
                >
                  <option value="data_dir">Local data directory</option>
                  <option value="s3">S3-compatible storage</option>
                </select>
                <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                  <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                </div>
              </div>
            </div>

            <div v-show="isS3Selected" class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Provider</label>
                <div class="relative">
                  <select
                    v-model="form.storage.provider"
                    class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
                    :disabled="props.storageLocked"
                  >
                    <option value="generic_s3">Generic S3-compatible</option>
                    <option value="cloudflare_r2">Cloudflare R2</option>
                  </select>
                  <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                  </div>
                </div>
              </div>

              <div class="rounded-lg border border-white/5 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">
                {{ isCloudflareR2Selected ? 'Cloudflare R2 uses a single URL to derive endpoint, region, and bucket.' : 'Generic S3 keeps the previous endpoint, region, and bucket-based workflow.' }}
              </div>

              <div v-if="!isCloudflareR2Selected">
                <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Generic S3 help</p>
                <p class="mt-1 text-xs text-zinc-500">
                  Existing S3-compatible setups continue to work as before. Hetzner endpoint format like https://&lt;bucket-name&gt;.&lt;location&gt;.your-objectstorage.com is also supported.
                </p>
              </div>

              <div v-else>
                <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Cloudflare R2 URL format</p>
                <p class="mt-1 text-xs text-zinc-500">
                  Enter a URL like https://[ACCOUNT_ID].eu.r2.cloudflarestorage.com/[BUCKET]. Region and bucket are parsed automatically.
                </p>
              </div>
            </div>

            <div v-show="isS3Selected" class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs grid gap-4 md:grid-cols-2">
              <div v-if="isCloudflareR2Selected" class="md:col-span-2">
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Cloudflare R2 URL</label>
                <input
                  v-model="form.storage.providerUrl"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  placeholder="https://accountid.eu.r2.cloudflarestorage.com/my-bucket"
                />
                <p class="mt-2 text-xs text-zinc-500">Use your account endpoint plus bucket path. Example: https://abc123.eu.r2.cloudflarestorage.com/media</p>
              </div>

              <div v-if="!isCloudflareR2Selected">
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Endpoint URL</label>
                <input
                  v-model="form.storage.endpoint"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  placeholder="https://my-bucket.nbg1.your-objectstorage.com"
                />
              </div>

              <div v-if="!isCloudflareR2Selected">
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Region</label>
                <input
                  v-model="form.storage.region"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  placeholder="eu-central-1"
                />
              </div>

              <div v-if="!isCloudflareR2Selected">
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Bucket</label>
                <input
                  v-model="form.storage.bucket"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  placeholder="my-bucket"
                />
              </div>

              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Prefix (optional)</label>
                <input
                  v-model="form.storage.prefix"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  placeholder="guild-a"
                />
              </div>

              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Access Key</label>
                <input
                  v-model="form.storage.accessKey"
                  type="text"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  autocomplete="off"
                  :placeholder="form.storage.hasAccessKey ? 'Stored access key configured — leave blank to keep unchanged' : 'Enter access key'"
                />
              </div>

              <div>
                <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Secret Key</label>
                <input
                  v-model="form.storage.secretKey"
                  type="password"
                  class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
                  :disabled="props.storageLocked"
                  autocomplete="new-password"
                  :placeholder="form.storage.hasSecretKey ? 'Stored secret key configured — leave blank to keep unchanged' : 'Enter secret key'"
                />
              </div>

              <div class="md:col-span-2 flex items-center gap-3">
                <button
                  class="bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
                  :disabled="s3TestState === 'testing' || props.storageLocked"
                  @click="emit('test-storage')"
                >
                  {{ s3TestState === 'testing' ? 'Testing...' : isCloudflareR2Selected ? 'Test R2 Connection' : 'Test S3 Connection' }}
                </button>
                <p
                  v-if="s3TestMessage"
                  class="text-xs"
                  :class="s3TestState === 'success' ? 'text-emerald-300' : s3TestState === 'error' ? 'text-rose-300' : 'text-zinc-500'"
                >
                  {{ s3TestMessage }}
                </p>
              </div>
            </div>

            <p v-if="saveError" class="text-sm text-rose-300">{{ saveError }}</p>
            <p v-if="saveMessage" class="text-sm text-emerald-300">{{ saveMessage }}</p>
            <p v-if="storageLockMessage" class="text-sm text-amber-200">{{ storageLockMessage }}</p>
          </div>
        </div>

        <div class="px-8 py-5 phone:px-4 phone:py-3 border-t border-white/5 bg-zinc-950/80 backdrop-blur-xs">
          <p
            v-if="hasUnsavedChanges"
            class="mb-3 rounded-sm border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
          >
            You have unsaved server settings changes.
          </p>
          <div class="flex justify-end gap-3">
            <button class="text-zinc-400 hover:text-white text-sm font-medium px-4 py-2 transition-colors" @click="visible = false">Cancel</button>
            <button
              class="bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300 text-white px-6 py-2 rounded-lg text-sm font-medium transition-colors duration-200 shadow-xs"
              :disabled="saveDisabled"
              @click="emit('save')"
            >
              {{ saveLabel }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
