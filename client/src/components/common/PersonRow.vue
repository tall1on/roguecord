<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../stores/chat'
import AppAvatar from './AppAvatar.vue'

/** Somebody in a list. The name is for those who are no longer members. */
const props = defineProps<{ userId: string; name: string }>()
const chat = useChatStore()
const user = computed(() => chat.users.find(({ id }) => id === props.userId))
const shownName = computed(() => user.value?.username ?? props.name)
</script>

<template>
  <li class="flex items-center gap-3 rounded-lg px-1 py-0.5">
    <AppAvatar
      :src="user?.avatar_url ?? null"
      :fallback="shownName"
      wrapper-class="w-8 h-8 text-xs rounded-full bg-indigo-500/20 text-indigo-200 shrink-0 flex items-center justify-center font-bold"
      image-class="w-full h-full object-cover rounded-full"
    />
    <span class="min-w-0 truncate text-sm font-medium text-zinc-200">{{ shownName }}</span>
  </li>
</template>
