<script setup lang="ts">
import { useUnreadMentionsStore } from '../../../stores/unreadMentions'
import { openMenu } from '../../../ui/menus'
import { goToChannel } from '../../../ui/navigation'
import type { ChannelListViewChannel } from '../../../utils/channelListCore'
import { Lock } from 'lucide-vue-next'
import MentionBadge from '../../common/MentionBadge.vue'

/** A thread below its channel. */
const props = defineProps<{ thread: ChannelListViewChannel }>()
const unreadMentions = useUnreadMentionsStore()
const open = () => goToChannel(props.thread.id)
</script>

<template>
  <div
    tabindex="0"
    role="link"
    :aria-current="thread.isActive ? 'page' : undefined"
    class="group relative mb-[2px] ml-6 flex cursor-pointer items-center rounded-lg px-2 py-1 text-[13px] phone:min-h-11 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-400"
    :class="thread.baseRowClass"
    @click="open"
    @keydown.enter="open"
    @contextmenu="openMenu($event, 'channel', { channel: thread })"
  >
    <span class="absolute -left-3 -top-1 h-[calc(50%+0.25rem)] w-2.5 rounded-bl-md border-b border-l border-white/10" aria-hidden="true"></span>
    <span v-if="thread.showUnreadIndicator" class="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-white" title="Unread"></span>
    <span class="truncate font-medium">{{ thread.name }}</span>
    <Lock v-if="thread.locked" class="ml-1.5 h-3 w-3 shrink-0 text-zinc-500" aria-label="Locked" />
    <MentionBadge :count="unreadMentions.countIn(thread.id)" class="ml-auto" />
  </div>
</template>
