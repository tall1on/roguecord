<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Clock, Flag, X } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useModerationStore } from '../../stores/moderation'
import { openServerSettings } from '../../ui/settings'
import { formatMoment } from '../../utils/dateText'

/** Above the open channel: the own timeout, and complaints that wait for a moderator. */
const chatStore = useChatStore()
const moderation = useModerationStore()
const dismissed = ref(0)
const complaints = computed(() => moderation.openComplaints ?? 0)
// Only complaints that came after closing it bring the line back.
watch(complaints, (count) => { dismissed.value = Math.min(dismissed.value, count) })
</script>

<template>
  <div v-if="chatStore.ownTimeout" class="flex shrink-0 items-start gap-2 border-b border-amber-400/20 bg-amber-400/10 px-4 py-2 text-sm text-amber-200" role="status">
    <Clock class="mt-0.5 h-4 w-4 shrink-0" />
    <p class="min-w-0 break-words">
      You are timed out until {{ formatMoment(chatStore.ownTimeout.until) }}. Until then you can only read.
      <span v-if="chatStore.ownTimeout.reason" class="line-clamp-3">Reason: {{ chatStore.ownTimeout.reason }}</span>
    </p>
  </div>
  <div v-if="complaints > dismissed" class="flex shrink-0 items-center gap-2 border-b border-white/5 bg-zinc-900 px-4 py-1 text-sm text-zinc-300" role="status">
    <Flag class="h-4 w-4 shrink-0 text-indigo-400" />
    <span class="min-w-0 truncate">{{ complaints === 1 ? '1 open complaint' : `${complaints} open complaints` }}</span>
    <button type="button" class="rounded-lg px-2 py-1.5 font-medium text-indigo-400 hover:text-indigo-300" @click="openServerSettings('complaints')">View</button>
    <button type="button" class="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white" aria-label="Hide" @click="dismissed = complaints"><X class="h-4 w-4" /></button>
  </div>
</template>
