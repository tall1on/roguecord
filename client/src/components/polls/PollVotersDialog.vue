<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { usePagedList } from '../../composables/usePagedList'
import { useChatStore, type Message } from '../../stores/chat'
import PersonRow from '../common/PersonRow.vue'
import DialogField from '../dialogs/DialogField.vue'
import PagedList from '../settings/server/PagedList.vue'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ message: Message; answer: number }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
const poll = computed(() => (chat.activeChannelMessages.find(({ id }) => id === props.message.id) ?? props.message).poll!)
const answer = ref(props.answer)
const total = ref(0)
const list = usePagedList<{ user_id: string; username: string }>({
  ask: 'get_poll_voters',
  answer: 'poll_voters',
  params: () => ({ channel_id: props.message.channel_id, message_id: props.message.id, answer: answer.value }),
  items: (payload) => {
    total.value = payload.total
    return payload.voters
  },
  next: ({ next }) => next === null ? null : { after: next }
})
watch(answer, () => list.load(), { immediate: true })
</script>

<template>
  <DialogFrame title="Votes" :description="poll.question" @close="emit('close')">
    <DialogField v-slot="{ id, fieldClass }" label="Answer">
      <select :id="id" v-model="answer" autofocus :class="fieldClass">
        <option v-for="entry in poll.answers" :key="entry.id" :value="entry.id">{{ entry.emoji ? `${entry.emoji} ` : '' }}{{ entry.text }}</option>
      </select>
    </DialogField>
    <p v-if="list.loaded.value" class="my-3 text-xs text-zinc-500" role="status">{{ total }} {{ total === 1 ? 'vote' : 'votes' }}</p>
    <PagedList :list="list" empty="Nobody voted for this.">
      <PersonRow v-for="voter in list.entries.value" :key="voter.user_id" :user-id="voter.user_id" :name="voter.username" />
    </PagedList>
    <template #actions>
      <button type="button" class="rounded-lg bg-zinc-800 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
