<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../stores/chat'
import InviteList from '../../access/InviteList.vue'

const chatStore = useChatStore()
const address = computed(() => chatStore.savedConnections.find(({ id }) => id === chatStore.activeConnectionId)?.address ?? '')
</script>

<template>
  <div class="max-w-3xl pb-6">
    <p class="mb-5 text-sm text-zinc-400">All invites of this server. The whole code is only visible to the member who created it, because it can hand out their roles. New invites are created with the link button above the channels.</p>
    <InviteList :address="address" />
  </div>
</template>
