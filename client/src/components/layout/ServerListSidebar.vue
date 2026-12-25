<script setup lang="ts">
import { Mail, Plus, Search } from 'lucide-vue-next'
import { computed, reactive } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { toggleQuickSwitcher } from '../../features/keybinds'
import { useChatStore } from '../../stores/chat'
import { useOtherServersStore } from '../../stores/otherServers'
import { useUnreadMentionsStore } from '../../stores/unreadMentions'
import RougeCordMark from '../branding/RougeCordMark.vue'
import MentionBadge from '../common/MentionBadge.vue'

const SERVER_REFRESH_DEBOUNCE_MS = 5000

withDefaults(defineProps<{ phoneLayout?: boolean }>(), { phoneLayout: false })

const emit = defineEmits<{
  (e: 'open-create-server'): void
}>()

const chatStore = useChatStore()
const unreadMentions = useUnreadMentionsStore()
const others = useOtherServersStore()
const mentionsOn = (id: string) => chatStore.activeConnectionId === id ? unreadMentions.total : others.get(id)?.mentions ?? 0
const isUnread = (id: string) => chatStore.activeConnectionId !== id && !!others.get(id)?.unread
const describe = (id: string, name: string) => {
  const mentions = mentionsOn(id)
  return mentions ? `${name}, ${mentions} ${mentions === 1 ? 'mention' : 'mentions'}` : isUnread(id) ? `${name}, unread messages` : name
}
const route = useRoute()
const router = useRouter()
const inMessages = computed(() => route.name === 'messages')
function openServer(id: string, address: string) {
  if (inMessages.value) void router.push({ name: 'home' })
  if (id !== chatStore.activeConnectionId || !chatStore.isConnected) chatStore.connect(address)
}
const unread = computed(() => chatStore.inbox.unread)
let lastServerRefreshAt = 0
const failedServerIcons = reactive<Record<string, boolean>>({})

const getDisplayIconUrl = (connectionId: string, iconUrl?: string | null, cachedIconUrl?: string | null) => {
  if (!iconUrl) {
    return cachedIconUrl || null
  }

  if (failedServerIcons[connectionId]) {
    return cachedIconUrl || null
  }

  return iconUrl
}

const handleServerIconError = (connectionId: string) => {
  failedServerIcons[connectionId] = true
}

const handleServerIconLoad = (connectionId: string) => {
  if (failedServerIcons[connectionId]) {
    delete failedServerIcons[connectionId]
  }
}

const handleServerListOpened = () => {
  const now = Date.now()
  if (now - lastServerRefreshAt < SERVER_REFRESH_DEBOUNCE_MS) {
    return
  }

  lastServerRefreshAt = now
  chatStore.requestServerRefresh()
}
</script>

<template>
  <nav
    class="w-[72px] min-h-0 bg-zinc-950 border-r border-white/5 flex flex-col items-center py-4 phone:pb-[calc(1rem+env(safe-area-inset-bottom,0px))] gap-3 shrink-0 overflow-y-auto no-scrollbar relative z-10 shadow-xl"
    :class="{ 'touch-manipulation': phoneLayout }"
    @mouseenter="handleServerListOpened"
    @focusin="handleServerListOpened"
  >
    <div
      class="w-12 h-12 shrink-0 rounded-full hover:rounded-2xl flex items-center justify-center transition-all duration-300 cursor-pointer group bg-zinc-900 hover:bg-indigo-600/20 shadow-xs border border-white/5 hover:border-indigo-500/30"
      title="RougeCord"
    >
      <RougeCordMark :size="48" class="text-white group-hover:text-indigo-400 transition-colors" />
    </div>

    <RouterLink :to="{ name: 'messages' }" class="relative grid place-items-center w-12 h-12 shrink-0 rounded-2xl hover:bg-indigo-600 hover:text-white" :class="inMessages ? 'bg-indigo-600 text-white' : 'bg-zinc-900 text-indigo-300'" title="Private messages" aria-label="Private messages">
      <Mail :size="22" />
      <span v-if="unread" class="absolute -right-1 -top-1 rounded-full bg-indigo-500 text-white text-xs px-1.5">{{ unread }}</span>
    </RouterLink>
    <button type="button" class="grid place-items-center w-12 h-12 shrink-0 rounded-2xl bg-zinc-900 text-indigo-300 hover:bg-indigo-600 hover:text-white" title="Go to a channel, person or server" aria-label="Quick switcher" @click="toggleQuickSwitcher">
      <Search :size="20" />
    </button>
    <div class="w-8 h-[2px] shrink-0 bg-white/10 rounded-full my-1"></div>

    <button
      v-for="connection in chatStore.savedConnections"
      :key="connection.id"
      :aria-label="describe(connection.id, connection.name)"
      :title="connection.name"
      class="relative flex items-center justify-center w-full shrink-0 group cursor-pointer py-1"
      @click="openServer(connection.id, connection.address)"
    >
      <div
        class="absolute left-0 w-1 bg-white rounded-r-full transition-all duration-300 ease-out"
        :class="chatStore.activeConnectionId === connection.id ? (inMessages ? 'h-3 opacity-100' : 'h-10 opacity-100') : isUnread(connection.id) ? 'h-2 opacity-100 group-hover:h-6' : 'h-3 opacity-0 group-hover:opacity-100 group-hover:h-6'"
      ></div>

      <div
        class="w-12 h-12 shrink-0 flex items-center justify-center transition-all duration-300 font-bold text-lg overflow-hidden border"
        :class="!inMessages && chatStore.activeConnectionId === connection.id ? 'rounded-2xl bg-indigo-600 text-white border-indigo-500/50 shadow-lg shadow-indigo-600/20' : 'rounded-full hover:rounded-2xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white border-white/5 hover:border-white/10 shadow-xs'"
      >
        <img
          v-if="getDisplayIconUrl(connection.id, connection.iconUrl, connection.cachedIconUrl)"
          :src="getDisplayIconUrl(connection.id, connection.iconUrl, connection.cachedIconUrl) || undefined"
          alt="Server Icon"
          class="w-full h-full object-cover"
          @error="handleServerIconError(connection.id)"
          @load="handleServerIconLoad(connection.id)"
        />
        <span v-else>{{ connection.name.charAt(0).toUpperCase() }}</span>
      </div>
      <MentionBadge :count="mentionsOn(connection.id)" class="absolute bottom-0 right-1.5 ring-4 ring-zinc-950" />
    </button>

    <div
      class="w-12 h-12 shrink-0 rounded-full hover:rounded-2xl bg-zinc-900 hover:bg-green-500/20 text-green-500 hover:text-green-400 flex items-center justify-center transition-all duration-300 cursor-pointer mt-2 border border-white/5 hover:border-green-500/30 shadow-xs group"
      @click="emit('open-create-server')"
    >
      <Plus class="w-6 h-6 transform group-hover:rotate-90 transition-transform duration-300" />
    </div>
  </nav>
</template>
