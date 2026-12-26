<script setup lang="ts">
import { BadgeCheck, Ban, ShieldCheck } from 'lucide-vue-next'
import { computed, defineAsyncComponent } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { openDialog } from '../../ui/dialogs'
import type { Letter } from '../../utils/inboxTypes'
import InboxAvatar from './InboxAvatar.vue'

const props = defineProps<{ thread: string; latest?: Letter }>()
const SafetyNumberDialog = defineAsyncComponent(() => import('./SafetyNumberDialog.vue'))
const BlockPersonDialog = defineAsyncComponent(() => import('./BlockPersonDialog.vue'))
const { me, inbox, nameOf, cautionAbout } = useInboxPeople()
const roster = computed(() => props.thread.split(':'))

const compare = (person: string) => openDialog(SafetyNumberDialog, { person, name: nameOf(person, props.latest) })
const toggleBlock = (person: string) => {
  if (inbox.isBlocked(person)) inbox.submit({ type: 'person', person, value: { blocked: false } })
  else openDialog(BlockPersonDialog, { person, name: nameOf(person, props.latest) })
}
const buttonClass = 'flex items-center gap-2 rounded-md py-1.5 text-left text-xs font-medium hover:text-white phone:py-2.5'
</script>

<template>
  <aside class="custom-scrollbar overflow-y-auto border-l border-white/5 bg-zinc-950/60 p-4">
    <h3 class="mb-3 text-[11px] font-bold uppercase tracking-wider text-zinc-400">Participants ({{ roster.length }})</h3>
    <details v-for="peer in roster" :key="peer" class="py-2" :open="roster.length === 2 && peer !== me">
      <summary class="flex cursor-pointer items-center gap-2 text-zinc-300 hover:text-white">
        <InboxAvatar :name="nameOf(peer, latest)" /><span class="min-w-0 truncate">{{ nameOf(peer, latest) }}</span>
        <BadgeCheck v-if="inbox.isVerified(peer)" class="h-4 w-4 shrink-0 text-emerald-300" role="img" aria-label="Verified" />
        <Ban v-if="inbox.isBlocked(peer)" class="h-4 w-4 shrink-0 text-red-300" role="img" aria-label="Blocked" />
      </summary>
      <p v-if="cautionAbout(peer)" class="mt-2 text-xs text-amber-300">{{ cautionAbout(peer) }}</p>
      <div v-if="peer !== me" class="mt-2 flex flex-col">
        <button type="button" :class="buttonClass" class="text-indigo-300" @click="compare(peer)"><ShieldCheck class="h-4 w-4" /> {{ inbox.isVerified(peer) ? 'Verified. Safety number' : 'Compare safety number' }}</button>
        <button type="button" :class="buttonClass" class="text-red-300" @click="toggleBlock(peer)"><Ban class="h-4 w-4" /> {{ inbox.isBlocked(peer) ? 'Unblock' : 'Block' }}</button>
      </div>
      <p class="mt-2 text-[11px] text-zinc-500">Fingerprint</p>
      <code class="block select-all break-all text-xs text-zinc-400">{{ peer }}</code>
    </details>
  </aside>
</template>
