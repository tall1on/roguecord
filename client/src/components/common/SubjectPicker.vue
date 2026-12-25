<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ServerRole, User } from '../../stores/chat'
import AppAvatar from './AppAvatar.vue'
import SearchInput from './SearchInput.vue'

/** Finds a role or member by name. */
const props = withDefaults(defineProps<{ roles?: ServerRole[]; users: User[]; label: string }>(), { roles: () => [] })
const emit = defineEmits<{ pick: [subject: { type: 'role' | 'member'; id: string }] }>()

const MAX_SHOWN = 50
const search = ref('')
const matches = computed(() => {
  const text = search.value.trim().toLowerCase()
  const roles = props.roles.filter((role) => role.name.toLowerCase().includes(text))
  const users = props.users.filter((user) => user.username.toLowerCase().includes(text))
  return { roles, users: users.slice(0, MAX_SHOWN), more: Math.max(0, users.length - MAX_SHOWN) }
})
const rowClass = 'flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white touch:min-h-11'
</script>

<template>
  <div class="rounded-xl border border-white/5 bg-zinc-900 p-2">
    <SearchInput v-model="search" :label="label" focused />
    <div class="custom-scrollbar mt-2 max-h-60 overflow-y-auto">
      <template v-if="matches.roles.length">
        <p class="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-zinc-500">Roles</p>
        <button v-for="role in matches.roles" :key="role.id" type="button" :class="rowClass" @click="emit('pick', { type: 'role', id: role.id })">
          <span class="h-2.5 w-2.5 shrink-0 rounded-full" :style="{ backgroundColor: role.color || '#71717a' }"></span>
          <span class="truncate">{{ role.name }}</span>
        </button>
      </template>
      <template v-if="matches.users.length">
        <p v-if="roles.length" class="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-zinc-500">Members</p>
        <button v-for="user in matches.users" :key="user.id" type="button" :class="rowClass" @click="emit('pick', { type: 'member', id: user.id })">
          <AppAvatar :src="user.avatar_url" :fallback="user.username" wrapper-class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-[10px] font-bold text-indigo-400" image-class="h-full w-full rounded-full object-cover" />
          <span class="truncate">{{ user.username }}</span>
        </button>
      </template>
      <p v-if="matches.more" class="px-2 py-1.5 text-xs text-zinc-500">{{ matches.more }} more. Type a name to find them.</p>
      <p v-if="!matches.roles.length && !matches.users.length" class="px-2 py-1.5 text-sm text-zinc-500">Nobody found.</p>
    </div>
  </div>
</template>
