<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Clock, Flag, ScrollText, ShieldAlert, X } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useCommunityStore } from '../../stores/community'
import { useModerationStore } from '../../stores/moderation'
import { openServerSettings } from '../../ui/settings'
import { formatMoment } from '../../utils/dateText'

/** Above the open channel: the own timeout, what new members still have to do, a pause of joining, and complaints that wait for a moderator. */
const chatStore = useChatStore()
const moderation = useModerationStore()
const community = useCommunityStore()
const dismissed = ref(0)
const step = computed(() => chatStore.mustAcceptRules && community.state.rules
  ? { text: 'You can only read until you accept the rules of this server.', action: 'Read the rules' }
  : community.nextStep === 'questions' && community.isPostponed ? { text: 'This server has a few questions for you.', action: 'Answer' } : null)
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
  <div v-if="step" class="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-indigo-400/20 bg-indigo-500/10 px-4 py-1 text-sm text-indigo-100" role="status">
    <ScrollText class="h-4 w-4 shrink-0" />
    <span class="min-w-0 break-words">{{ step.text }}</span>
    <button type="button" class="min-h-9 rounded-lg px-2 font-semibold text-indigo-300 underline-offset-2 hover:underline touch:min-h-11" @click="community.isPostponed = false">{{ step.action }}</button>
  </div>
  <div v-if="community.pausedUntil" class="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-amber-400/20 bg-amber-400/10 px-4 py-1 text-sm text-amber-200" role="status">
    <ShieldAlert class="h-4 w-4 shrink-0" />
    <span class="min-w-0 break-words">Nobody new can join until {{ formatMoment(community.pausedUntil) }}.</span>
    <button type="button" class="min-h-9 rounded-lg px-2 font-semibold underline-offset-2 hover:underline touch:min-h-11" @click="openServerSettings('raids')">Change</button>
  </div>
  <div v-if="complaints > dismissed" class="flex shrink-0 items-center gap-2 border-b border-white/5 bg-zinc-900 px-4 py-1 text-sm text-zinc-300" role="status">
    <Flag class="h-4 w-4 shrink-0 text-indigo-400" />
    <span class="min-w-0 truncate">{{ complaints === 1 ? '1 open complaint' : `${complaints} open complaints` }}</span>
    <button type="button" class="rounded-lg px-2 py-1.5 font-medium text-indigo-400 hover:text-indigo-300" @click="openServerSettings('complaints')">View</button>
    <button type="button" class="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white" aria-label="Hide" @click="dismissed = complaints"><X class="h-4 w-4" /></button>
  </div>
</template>
