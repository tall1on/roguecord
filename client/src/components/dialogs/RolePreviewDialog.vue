<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore } from '../../stores/chat'
import { useRolePreviewStore } from '../../stores/rolePreview'
import { groupPermissions, relevantPermissions } from '../../utils/permissionView'
import { isAllUsersRoleKey, resolveUserPermissions } from '../../utils/serverPermissions'
import ChannelSelect from '../common/ChannelSelect.vue'
import PermissionResult from '../common/PermissionResult.vue'
import DialogFrame from '../ui/DialogFrame.vue'

const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const preview = useRolePreviewStore()
const isActive = computed(() => !!chat.rolePreview)
const isChosen = (roleId: string) => preview.chosen.some((role) => role.id === roleId)
const toggle = (roleId: string) => {
  const ids = preview.chosen.map((role) => role.id)
  preview.view(ids.includes(roleId) ? ids.filter((id) => id !== roleId) : [...ids, roleId])
}

const pickedChannelId = ref(chat.activeMainPanel.channelId ?? '')
const channel = computed(() => chat.activeServerChannels.find(({ id }) => id === pickedChannelId.value) ?? chat.activeServerChannels[0])
const channelId = computed({ get: () => channel.value?.id ?? '', set: (id) => { pickedChannelId.value = id } })
const rights = computed(() => channel.value
  ? groupPermissions('', relevantPermissions(channel.value.type)).flatMap((group) => group.permissions)
      .map(({ key, label }) => ({ key, label, granted: chat.canPreviewInChannel(channelId.value, key) }))
  : [])

const serverRights = computed(() => {
  const granted = new Set(resolveUserPermissions(chat.serverRoles.filter((role) => isAllUsersRoleKey(role.key) || isChosen(role.id))))
  return groupPermissions().flatMap((group) => group.permissions)
    .filter((permission) => !permission.channel)
    .map(({ key, label }) => ({ key, label, granted: granted.has(key) }))
})

const leave = () => {
  preview.leave()
  emit('close')
}
</script>

<template>
  <DialogFrame title="View server as roles" description="See the channels and rights of somebody who has only these roles. Only your view changes. Channels that you cannot see yourself stay hidden." width="w-[36rem]" @close="emit('close')">
    <fieldset>
      <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Roles</legend>
      <div class="flex flex-wrap gap-2">
        <label
          v-for="role in preview.choices"
          :key="role.id"
          class="flex min-h-9 max-w-full cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors focus-within:outline-2 focus-within:outline-indigo-400 touch:min-h-11"
          :class="isChosen(role.id) ? 'border-indigo-400/50 bg-indigo-500/15 text-white' : 'border-white/10 text-zinc-300 hover:bg-zinc-800'"
        >
          <input type="checkbox" class="accent-indigo-500" :checked="isChosen(role.id)" @change="toggle(role.id)" />
          <span class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: role.color || '#71717a' }"></span>
          <span class="truncate">{{ role.name }}</span>
        </label>
      </div>
      <p class="mt-2 text-xs text-zinc-500">The rights that everyone has are always included.</p>
    </fieldset>

    <template v-if="isActive">
      <template v-if="channel">
        <ChannelSelect v-model="channelId" class="mt-5" label="Rights in" :channels="chat.activeServerChannels" />
        <ul class="mt-2"><PermissionResult v-for="right in rights" :key="right.key" :label="right.label" :granted="right.granted" /></ul>
      </template>
      <p v-else class="mt-5 text-sm text-amber-200">These roles cannot see any channel.</p>
      <h3 class="mt-5 text-xs font-bold uppercase tracking-wider text-zinc-400">Rights on the whole server</h3>
      <ul class="mt-2"><PermissionResult v-for="right in serverRights" :key="right.key" :label="right.label" :granted="right.granted" /></ul>
    </template>
    <button v-else type="button" class="mt-5 text-sm font-medium text-indigo-300 hover:text-indigo-200 touch:min-h-11" @click="preview.view([])">View as a member without roles</button>

    <template #actions>
      <button v-if="isActive" type="button" class="px-4 py-2 text-sm font-medium text-zinc-300 transition-colors hover:text-white" @click="leave">Leave this view</button>
      <button type="button" class="rounded-lg bg-zinc-800 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="emit('close')">{{ isActive ? 'Show the server' : 'Close' }}</button>
    </template>
  </DialogFrame>
</template>
