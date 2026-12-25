<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChatStore } from '../../stores/chat'
import { useEventsStore } from '../../stores/events'
import { notify } from '../../ui/notices'
import { createEventLink, type ServerEvent } from '../../utils/events'
import { getPostingProblem } from '../../utils/messageRights'
import ChannelSelect from '../common/ChannelSelect.vue'
import ActionDialog from '../dialogs/ActionDialog.vue'

const props = defineProps<{ event: ServerEvent }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const store = useEventsStore()
const channels = computed(() => chat.channels.filter((channel) => channel.type === 'text' && !getPostingProblem(channel)))
const channelId = ref(channels.value.find(({ id }) => id === chat.activeChannelId)?.id ?? channels.value[0]?.id ?? '')

const share = async () => {
  // In brackets, because a preview of the address would show nothing.
  const content = `<${createEventLink(store.address, props.event.id)}>`
  await chat.request('send_message', { channel_id: channelId.value, content, reply_to_message_id: null }, ({ type, payload }) =>
    type === 'new_message' && payload.message?.user_id === chat.currentUser?.id && payload.message.content === content ? true : null)
  notify(`Shared in #${chat.channels.find(({ id }) => id === channelId.value)?.name}`)
}
</script>

<template>
  <ActionDialog :title="`Share: ${event.name}`" description="Posts the event in a channel." action="Share" :disabled="!channelId" :run="share" @close="emit('close')">
    <ChannelSelect v-if="channels.length" v-model="channelId" :channels="channels" label="Channel" />
    <p v-else class="text-sm text-zinc-400">There is no channel you can write in.</p>
    <p v-if="event.channel_id" class="text-xs text-zinc-500">Only members who can see the voice channel see the event.</p>
  </ActionDialog>
</template>
