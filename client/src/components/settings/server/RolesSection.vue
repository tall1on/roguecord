<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-vue-next'
import { useChatStore } from '../../../stores/chat'
import { onServerEvent } from '../../../stores/serverEvents'
import { DEFAULT_ROLE_COLOR, isRoleChanged, type RoleForm } from '../../../utils/roleForm'
import { isAdminRoleKey, isAllUsersRoleKey } from '../../../utils/serverPermissions'
import SplitPane from '../SplitPane.vue'
import RoleEditor from './roles/RoleEditor.vue'
import { useServerSettingsForm } from './serverSettingsForm'

const chat = useChatStore()
const settings = useServerSettingsForm()
const { form } = settings

const roles = computed(() => [...form.value.roles].sort((a, b) => b.position - a.position || a.name.localeCompare(b.name)))
const movable = computed(() => roles.value.filter((role) => !role.isDefault && !isAdminRoleKey(role.key) && !isAllUsersRoleKey(role.key)))
const saved = (roleId: string) => chat.serverRoles.find((role) => role.id === roleId)
const mayEdit = (role: RoleForm) => chat.canManageServerRole(saved(role.id))
const isChanged = (role: RoleForm) => { const before = saved(role.id); return !!before && isRoleChanged(role, before) }

const selectedId = ref('')
const detailsOpen = ref(false)
const selected = computed(() => roles.value.find((role) => role.id === selectedId.value) ?? movable.value.find(mayEdit) ?? roles.value[0])
const select = (roleId: string) => {
  selectedId.value = roleId
  detailsOpen.value = true
}

const memberCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const user of chat.users) for (const { id } of chat.resolveUserServerRoles(user)) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
})

const creating = ref(false)
const newName = ref('')
const newColor = ref(DEFAULT_ROLE_COLOR)
const create = () => {
  const name = newName.value.trim()
  if (!name) return
  settings.createRole({ name, color: newColor.value === DEFAULT_ROLE_COLOR ? null : newColor.value, permissions: [] })
}
// Only whoever created a role gets this message.
onUnmounted(onServerEvent('server_role_created', ({ role }) => {
  if (!creating.value || !role?.id) return
  creating.value = false
  newName.value = ''
  newColor.value = DEFAULT_ROLE_COLOR
  select(role.id)
}))

/** The role that takes the place, if both may be moved. */
const neighbor = (role: RoleForm, steps: number) => {
  const index = movable.value.findIndex(({ id }) => id === role.id)
  const other = index < 0 ? undefined : movable.value[index + steps]
  return other && mayEdit(role) && mayEdit(other) ? other : undefined
}
const move = (role: RoleForm, steps: number) => {
  for (let step = 0; step < Math.abs(steps); step++) settings.moveRole({ roleId: role.id, direction: steps < 0 ? 'up' : 'down' })
}

const draggedId = ref('')
const dragOverId = ref('')
const stepsTo = (target: RoleForm) => {
  const ids = movable.value.map(({ id }) => id)
  return ids.includes(draggedId.value) && ids.includes(target.id) ? ids.indexOf(target.id) - ids.indexOf(draggedId.value) : 0
}
const startDrag = (event: DragEvent, role: RoleForm) => {
  draggedId.value = role.id
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}
const dragOver = (event: DragEvent, role: RoleForm) => {
  if (!stepsTo(role) || !mayEdit(role)) return
  event.preventDefault()
  dragOverId.value = role.id
}
const endDrag = () => { draggedId.value = dragOverId.value = '' }
const drop = (role: RoleForm) => {
  const dragged = roles.value.find(({ id }) => id === draggedId.value)
  if (dragged) move(dragged, stepsTo(role))
  endDrag()
}

const iconButton = 'grid h-7 w-7 place-items-center rounded-md text-zinc-400 hover:bg-zinc-700 hover:text-white disabled:opacity-25 touch:h-11 touch:w-9'
</script>

<template>
  <SplitPane :open="detailsOpen" back-label="All roles" class="max-w-5xl" @back="detailsOpen = false">
    <template #list>
      <div class="mb-2 flex items-center justify-between gap-2">
        <h4 class="text-xs font-bold uppercase tracking-wider text-zinc-400">Highest first</h4>
        <button type="button" class="grid h-8 w-8 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white touch:h-11 touch:w-11" :aria-label="creating ? 'Do not create a role' : 'Create a role'" :title="creating ? 'Cancel' : 'Create a role'" :aria-expanded="creating" @click="creating = !creating"><component :is="creating ? X : Plus" class="h-4 w-4" /></button>
      </div>

      <form v-if="creating" class="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/5 bg-zinc-900 p-2" @submit.prevent="create">
        <input v-model="newName" type="text" maxlength="64" required aria-label="Name of the new role" placeholder="Name of the new role" class="min-h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-950 px-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50 touch:min-h-11" />
        <input v-model="newColor" type="color" aria-label="Color of the new role" class="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-white/10 bg-zinc-950 touch:h-11" />
        <button type="submit" class="min-h-9 w-full rounded-lg bg-indigo-600 px-3 text-sm font-medium text-white transition-colors hover:bg-indigo-500 touch:min-h-11">Create role</button>
      </form>

      <ul class="space-y-0.5">
        <li
          v-for="role in roles"
          :key="role.id"
          class="group relative flex items-center rounded-lg transition-colors"
          :class="[selected?.id === role.id ? 'bg-zinc-800 phone:bg-transparent' : 'hover:bg-zinc-800/50', dragOverId === role.id ? 'ring-1 ring-indigo-400/70' : '', draggedId === role.id ? 'opacity-60' : '']"
          :draggable="movable.includes(role) && mayEdit(role)"
          @dragstart="startDrag($event, role)"
          @dragover="dragOver($event, role)"
          @dragleave="dragOverId = ''"
          @drop.prevent="drop(role)"
          @dragend="endDrag"
        >
          <button
            type="button"
            class="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm font-medium touch:min-h-11"
            :class="selected?.id === role.id ? 'text-white' : 'text-zinc-300'"
            :aria-current="selected?.id === role.id ? 'true' : undefined"
            @click="select(role.id)"
          >
            <span class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: role.color }"></span>
            <span class="min-w-0 flex-1 truncate">{{ role.name || role.key }}</span>
            <span v-if="isChanged(role)" class="text-amber-300" title="Unsaved changes" aria-label="with unsaved changes">•</span>
            <span class="shrink-0 text-xs tabular-nums text-zinc-500" title="Members with this role">{{ memberCounts.get(role.id) ?? 0 }}</span>
          </button>
          <span class="flex shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100" :class="neighbor(role, -1) || neighbor(role, 1) ? '' : 'invisible'">
            <button type="button" :class="iconButton" :disabled="!neighbor(role, -1)" :aria-label="`Move ${role.name} up`" title="Move up" @click="move(role, -1)"><ChevronUp class="h-4 w-4" /></button>
            <button type="button" :class="iconButton" :disabled="!neighbor(role, 1)" :aria-label="`Move ${role.name} down`" title="Move down" @click="move(role, 1)"><ChevronDown class="h-4 w-4" /></button>
          </span>
        </li>
      </ul>
      <p class="mt-3 text-xs leading-5 text-zinc-500">You can change roles below your highest one, and only rights you have yourself.</p>
    </template>

    <RoleEditor v-if="selected" :key="selected.id" :role="selected" :editable="mayEdit(selected)" @deleted="detailsOpen = false" />
  </SplitPane>
</template>
