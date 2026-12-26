<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore, type User } from '../../stores/chat'
import { useModerationStore } from '../../stores/moderation'
import { useServerTagsStore } from '../../stores/serverTags'
import { formatMoment } from '../../utils/dateText'
import { getAuthorBadge } from '../../utils/messageOrigins'
import AuthorBadge from '../common/AuthorBadge.vue'
import ServerTag from '../common/ServerTag.vue'

/** At the top of the member menu: who hides behind a nickname, and the timeout for those who may see it. */
const props = defineProps<{ target: { user: User } }>()

const chatStore = useChatStore()
const moderation = useModerationStore()
const member = computed(() => chatStore.users.find(({ id }) => id === props.target.user.id) ?? props.target.user)
const timeout = computed(() => moderation.timeouts.get(member.value.id))
const badge = computed(() => getAuthorBadge(member.value))
const serverTags = useServerTagsStore()
const tag = computed(() => serverTags.get(member.value.id))
const moderator = computed(() => chatStore.users.find(({ id }) => id === timeout.value?.moderator_user_id)?.username)
</script>

<template>
  <div class="space-y-1 px-2 pb-1.5 text-xs text-zinc-400">
    <p v-if="badge" class="flex items-center gap-1.5"><AuthorBadge :badge="badge" />{{ member.is_bot ? 'A program, not a person' : 'An account of the server' }}</p>
    <p v-if="member.nickname" class="break-words">Account name: <span class="font-semibold text-zinc-200">{{ member.account_name }}</span></p>
    <p v-if="tag" class="flex items-center gap-1.5">Wears the tag <ServerTag :tag="tag" /></p>
    <template v-if="timeout">
      <p class="text-amber-300">Timed out until {{ formatMoment(timeout.until) }}<template v-if="moderator"> by {{ moderator }}</template></p>
      <p v-if="timeout.reason" class="line-clamp-4 break-words">Reason: {{ timeout.reason }}</p>
    </template>
  </div>
</template>
