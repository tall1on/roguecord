<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Bell, BellRing, MoreHorizontal } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { openMenu } from '../../ui/menus'
import { setFollowing } from '../../ui/threads'

const props = defineProps<{ channel: Channel }>()
const chat = useChatStore()
const thread = computed(() => chat.threads.get(props.channel.id))
const following = computed(() => chat.followedThreadIds.has(props.channel.id))
const button = ref<HTMLButtonElement | null>(null)

const openActions = (event: MouseEvent) => {
  const { left, bottom } = button.value!.getBoundingClientRect()
  openMenu(new MouseEvent('contextmenu', { clientX: left, clientY: bottom }), 'channel', { channel: props.channel })
  // Without a pointer, the focus goes along.
  if (event.detail === 0) void nextTick(() => document.querySelector<HTMLElement>('[role="menu"] button')?.focus())
}
const buttonClass = 'grid h-9 w-9 place-items-center rounded-xl text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white'
</script>

<template>
  <template v-if="thread">
    <!-- On phones it is only in the menu, to leave room for the name. -->
    <button
      type="button"
      :class="[buttonClass, following ? 'text-indigo-300' : '']"
      class="phone:hidden"
      :title="following ? 'You follow this thread. Click to stop' : 'Follow this thread'"
      aria-label="Follow this thread"
      :aria-pressed="following"
      @click="setFollowing(thread, !following)"
    >
      <component :is="following ? BellRing : Bell" class="h-[18px] w-[18px]" />
    </button>
    <button ref="button" type="button" :class="buttonClass" class="phone:h-11 phone:w-11" title="More" aria-label="Actions for this thread" aria-haspopup="menu" @click="openActions">
      <MoreHorizontal class="h-[18px] w-[18px]" />
    </button>
  </template>
</template>
