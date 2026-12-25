<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { usePagedList } from '../../../composables/usePagedList'
import { useChatStore } from '../../../stores/chat'
import { describeAuditAction, describeAuditDetails, labelAuditAction, type AuditEntryView } from '../../../utils/auditText'
import { formatMoment } from '../../../utils/dateText'
import PagedList from './PagedList.vue'

type AuditEntry = AuditEntryView & { id: number; actor_id: string; actor_name: string | null; reason: string | null; created_at: number }

const chatStore = useChatStore()
const memberId = ref('')
const action = ref('')
const actions = ref<string[]>([])

const list = usePagedList<AuditEntry>({
  ask: 'get_audit_log',
  answer: 'audit_log',
  params: () => ({ member_id: memberId.value || undefined, action: action.value || undefined }),
  items: (payload) => { actions.value = payload.actions; return payload.entries },
  next: (payload) => payload.next === null ? null : { before: payload.next }
})
watch([memberId, action], () => list.load())
onMounted(() => list.load())

const members = computed(() => [...chatStore.users].sort((a, b) => a.username.localeCompare(b.username)))
const groups = computed(() => {
  const result = new Map<string, string[]>()
  for (const entry of actions.value) {
    const group = entry.split('.')[0]!
    result.set(group, [...result.get(group) ?? [], entry])
  }
  return [...result]
})

const names = computed(() => new Map([
  ...chatStore.users.map((user) => [user.id, user.username] as const),
  ...chatStore.channels.map((channel) => [channel.id, `#${channel.name}`] as const),
  ...chatStore.categories.map((category) => [category.id, category.name] as const),
  ...chatStore.serverRoles.map((role) => [role.id, role.name] as const)
]))
const lookup = (id: string) => names.value.get(id) ?? null
const selectClass = 'min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-900 p-2.5 text-sm font-medium text-white outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50'
</script>

<template>
  <div class="max-w-3xl pb-6">
    <div class="mb-4 flex gap-3 phone:flex-col phone:gap-2">
      <select v-model="memberId" aria-label="Member" :class="selectClass">
        <option value="">All members</option>
        <option v-for="member in members" :key="member.id" :value="member.id">{{ member.username }}</option>
      </select>
      <select v-model="action" aria-label="Action" :class="selectClass">
        <option value="">All actions</option>
        <optgroup v-for="[group, entries] in groups" :key="group" :label="labelAuditAction(group)">
          <option v-if="entries.length > 1" :value="`${group}.`">{{ labelAuditAction(group) }}: everything</option>
          <option v-for="entry in entries" :key="entry" :value="entry">{{ labelAuditAction(entry) }}</option>
        </optgroup>
      </select>
    </div>
    <PagedList :list="list" :empty="memberId || action ? 'Nothing matches these filters.' : 'Nothing has happened yet.'">
      <li v-for="entry in list.entries.value" :key="entry.id" class="rounded-xl border border-white/5 bg-zinc-900 px-4 py-3 text-sm">
        <div class="flex items-baseline gap-3">
          <p class="min-w-0 flex-1 break-words text-zinc-300">
            <span class="font-semibold text-white">{{ entry.actor_name ?? 'Unknown member' }}</span> {{ describeAuditAction(entry, lookup) }}
          </p>
          <time class="shrink-0 text-xs text-zinc-500" :datetime="new Date(entry.created_at).toISOString()">{{ formatMoment(entry.created_at) }}</time>
        </div>
        <p v-if="entry.reason" class="mt-1 break-words text-zinc-400">Reason: {{ entry.reason }}</p>
        <p v-for="line in describeAuditDetails(entry.details, lookup)" :key="line" class="mt-1 break-words text-xs text-zinc-500">{{ line }}</p>
      </li>
    </PagedList>
    <p class="mt-4 text-xs text-zinc-500">Entries are kept for 90 days.</p>
  </div>
</template>
