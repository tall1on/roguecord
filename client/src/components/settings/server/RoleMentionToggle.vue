<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../stores/chat'

/** Saves at once, apart from the rest of the role. */
const props = defineProps<{ roleId: string }>()

const chatStore = useChatStore()
const role = computed(() => chatStore.serverRoles.find(({ id }) => id === props.roleId) ?? null)
const toggle = (event: Event) => {
  const box = event.target as HTMLInputElement
  const mentionable = box.checked
  // It changes when the server says so.
  box.checked = !mentionable
  chatStore.send('set_role_mentionable', { role_id: props.roleId, mentionable })
}
</script>

<template>
  <label v-if="role" class="flex items-start gap-3 text-sm text-zinc-200" :class="chatStore.canManageServerRole(role) ? 'cursor-pointer' : 'opacity-60'">
    <input type="checkbox" class="mt-0.5 h-4 w-4 shrink-0 accent-indigo-500" :checked="role.mentionable" :disabled="!chatStore.canManageServerRole(role)" @change="toggle" />
    <span class="min-w-0">
      <span class="block font-semibold">Anyone can mention this role</span>
      <span class="block text-xs leading-5 text-zinc-500">Otherwise only members who may mention everyone can.</span>
    </span>
  </label>
</template>
