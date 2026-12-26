<script setup lang="ts">
import { Clock } from 'lucide-vue-next'
import { computed } from 'vue'
import { useModerationStore } from '../../../stores/moderation'
import { useServerTagsStore } from '../../../stores/serverTags'
import { formatMoment } from '../../../utils/dateText'
import { getAuthorBadge } from '../../../utils/messageOrigins'
import AppAvatar from '../../common/AppAvatar.vue'
import AuthorBadge from '../../common/AuthorBadge.vue'
import ServerTag from '../../common/ServerTag.vue'
import type { User } from '../../../stores/chat'
import type { ChatViewMemberViewData } from '../../../utils/chatViewCore'

const props = defineProps<{ user: User; view: ChatViewMemberViewData; offline?: boolean }>()

const moderation = useModerationStore()
const serverTags = useServerTagsStore()
const badge = computed(() => getAuthorBadge(props.user))
const tag = computed(() => serverTags.get(props.user.id))
/** Only moderators hear of the timeouts of others. */
const timeoutLabel = computed(() => {
  const timeout = moderation.timeouts.get(props.user.id)
  return timeout ? `Timed out until ${formatMoment(timeout.until)}` : ''
})
</script>

<template>
  <div class="flex items-center px-2 py-1.5 hover:bg-zinc-900/80 rounded-lg cursor-pointer group transition-all duration-200" :class="offline ? 'opacity-60 hover:opacity-100' : ''">
    <AppAvatar
      :src="user.avatar_url"
      :fallback="user.username"
      :wrapper-class="`relative w-8 h-8 rounded-full shrink-0 flex items-center justify-center font-bold mr-3 text-sm overflow-visible ${offline ? 'bg-zinc-800 text-zinc-400' : 'bg-indigo-500/20 text-indigo-400'}`"
      :image-class="`w-full h-full object-cover rounded-full ${offline ? 'grayscale opacity-70 group-hover:opacity-100 transition-opacity' : ''}`"
    >
      <div class="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-zinc-950 group-hover:border-zinc-900 transition-colors" :class="view.presenceColorClass"></div>
    </AppAvatar>
    <div class="flex-1 min-w-0">
      <div class="flex items-center gap-1.5">
        <div class="role-color min-w-0 text-[13px] truncate transition-colors" :class="offline ? 'font-medium group-hover:text-zinc-300' : 'font-semibold group-hover:text-white'" :style="{ color: offline ? view.offlineColor : view.onlineColor }">{{ user.username }}</div>
        <AuthorBadge v-if="badge" :badge="badge" />
        <ServerTag v-if="tag" :tag="tag" />
      </div>
      <div v-if="view.statusLine" v-twemoji="view.statusLine" class="text-[11px] truncate mt-0.5 transition-colors" :class="offline ? 'text-zinc-600 group-hover:text-zinc-500' : 'text-zinc-500 group-hover:text-zinc-400'"></div>
    </div>
    <span v-if="timeoutLabel" class="ml-2 shrink-0 text-amber-300" role="img" :aria-label="timeoutLabel" :title="timeoutLabel"><Clock class="h-4 w-4" /></span>
  </div>
</template>
