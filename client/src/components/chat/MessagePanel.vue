<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { X } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { messagePanel } from '../../ui/messageTools'

const props = defineProps<{ channel: Channel }>()
const chatStore = useChatStore()
/** The threads next to a thread are those of its channel. */
const threadsChannel = computed(() => props.channel.parent_id ? chatStore.channels.find(({ id }) => id === props.channel.parent_id) : props.channel)

const MessageSearch = defineAsyncComponent(() => import('./MessageSearch.vue'))
const PinnedMessages = defineAsyncComponent(() => import('./PinnedMessages.vue'))
const ThreadsPanel = defineAsyncComponent(() => import('../threads/ThreadsPanel.vue'))
const title = computed(() => messagePanel.value === 'pins' ? 'Pinned messages' : messagePanel.value === 'threads' ? 'Threads' : 'Search')
const close = () => { messagePanel.value = null }
</script>

<template>
  <!-- Next to the messages where there is room, otherwise above them. -->
  <section
    class="z-20 flex w-[22rem] shrink-0 flex-col border-l border-white/5 bg-zinc-950 max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:max-w-full max-xl:shadow-2xl phone:inset-0 phone:w-full phone:border-l-0"
    :aria-label="title"
    @keydown.esc.stop="close"
  >
    <header class="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/5 px-4">
      <h2 class="truncate text-sm font-bold text-white">{{ title }}</h2>
      <button type="button" class="-mr-2 grid h-9 w-9 place-items-center rounded-xl text-zinc-400 hover:bg-zinc-800 hover:text-white phone:h-11 phone:w-11" :aria-label="`Close ${title.toLowerCase()}`" @click="close">
        <X class="h-4 w-4" />
      </button>
    </header>
    <PinnedMessages v-if="messagePanel === 'pins'" :key="channel.id" :channel="channel" />
    <ThreadsPanel v-else-if="messagePanel === 'threads'" :channel="threadsChannel ?? channel" />
    <MessageSearch v-else />
  </section>
</template>
