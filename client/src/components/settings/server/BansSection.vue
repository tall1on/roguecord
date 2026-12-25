<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { usePagedList } from '../../../composables/usePagedList'
import { useChatStore } from '../../../stores/chat'
import { onServerEvent } from '../../../stores/serverEvents'
import { formatMoment } from '../../../utils/dateText'
import PagedList from './PagedList.vue'

type Ban = {
  id: string; user_id: string | null; username: string | null; account_name: string | null; identity: boolean; by_ip: boolean; ip: string | null
  reason: string | null; moderator_name: string | null; created_at: number | null; expires_at: number | null; can_lift: boolean
}

const chatStore = useChatStore()
const query = ref('')
const total = ref(0)
const lifting = ref<string | null>(null)
const liftError = ref('')
const canSearchIps = computed(() => chatStore.currentUserHasPermission('view_member_ips'))

const list = usePagedList<Ban>({
  ask: 'get_bans',
  answer: 'bans_list',
  params: () => ({ query: query.value }),
  items: (payload) => { total.value = payload.total; return payload.bans },
  next: (payload) => payload.offset + payload.bans.length < payload.total ? { offset: payload.offset + payload.bans.length } : null
})

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => { clearTimeout(timer); timer = setTimeout(() => list.load(), 250) })
const stopListening = onServerEvent('bans_changed', () => { void list.load() })
onMounted(() => list.load())
onUnmounted(() => { clearTimeout(timer); stopListening() })

const lift = async (ban: Ban) => {
  if (lifting.value || !window.confirm(`Lift the ban of ${ban.username ?? 'this member'}?`)) return
  lifting.value = ban.id
  liftError.value = ''
  try {
    await chatStore.request('unban_member', { ban_id: ban.id }, (message) => message?.type === 'member_unbanned' && message.payload?.ban_id === ban.id ? true : null)
  } catch (error) {
    liftError.value = error instanceof Error ? error.message : 'Could not lift the ban'
  } finally {
    lifting.value = null
  }
}

const describeTarget = (ban: Ban) => [ban.identity ? 'Account' : '', ban.by_ip ? `IP address${ban.ip ? ` ${ban.ip}` : ''}` : ''].filter(Boolean).join(' and ')
</script>

<template>
  <div class="max-w-3xl pb-6">
    <input
      v-model="query"
      type="search"
      maxlength="100"
      aria-label="Search bans"
      class="mb-4 w-full rounded-lg border border-white/10 bg-zinc-900 p-2.5 text-sm font-medium text-white outline-hidden placeholder:text-zinc-500 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
      :placeholder="canSearchIps ? 'Search by name, reason, moderator or IP address' : 'Search by name, reason or moderator'"
    />
    <p v-if="liftError" class="mb-3 text-sm text-rose-300" role="alert">{{ liftError }}</p>
    <PagedList :list="list" :empty="query ? 'No ban matches your search.' : 'Nobody is banned.'">
      <li v-for="ban in list.entries.value" :key="ban.id" class="flex items-start gap-4 rounded-xl border border-white/5 bg-zinc-900 p-4 phone:flex-col phone:gap-3">
        <div class="min-w-0 flex-1 text-sm">
          <p class="break-words font-semibold text-white">
            {{ ban.username ?? 'Unknown member' }}
            <span v-if="ban.account_name && ban.account_name !== ban.username" class="font-normal text-zinc-500">({{ ban.account_name }})</span>
          </p>
          <p class="mt-1 break-words text-zinc-300">{{ ban.reason ?? 'No reason given' }}</p>
          <p class="mt-1 break-words text-xs text-zinc-500">
            {{ describeTarget(ban) }}, banned<template v-if="ban.moderator_name"> by {{ ban.moderator_name }}</template><template v-if="ban.created_at">, {{ formatMoment(ban.created_at) }}</template>.
            <span :class="ban.expires_at ? 'text-amber-300' : ''">{{ ban.expires_at ? `Ends ${formatMoment(ban.expires_at)}.` : 'Does not end by itself.' }}</span>
          </p>
        </div>
        <button
          type="button"
          class="shrink-0 rounded-lg bg-zinc-800 px-3 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!ban.can_lift || lifting === ban.id"
          :title="ban.can_lift ? undefined : 'Your highest role is not above the one of this member'"
          @click="lift(ban)"
        >Lift ban</button>
      </li>
    </PagedList>
    <p v-if="list.entries.value.length" class="mt-3 text-xs text-zinc-500">{{ total === 1 ? '1 ban' : `${total} bans` }}</p>
  </div>
</template>
