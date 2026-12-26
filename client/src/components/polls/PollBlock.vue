<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { Check, Trophy } from 'lucide-vue-next'
import { useNow } from '../../composables/useNow'
import { useChatStore, type Message } from '../../stores/chat'
import { usePollsStore } from '../../stores/polls'
import { openPollVoters } from '../../ui/pollDialogs'
import { canDeleteMessage } from '../../utils/messageRights'
import { readPollRows } from '../../utils/polls'
import { formatRelative } from '../../utils/timestamps'
import { formatDateTime } from '../../utils/timeFormat'

const props = defineProps<{ message: Message }>()

const chat = useChatStore()
const polls = usePollsStore()
const name = useId()
const poll = computed(() => props.message.poll!)
const own = computed(() => polls.own.get(props.message.id))
const now = useNow(() => !poll.value.ended_at && !!poll.value.ends_at)
watch(() => [props.message.id, polls.connection], () => polls.load(props.message), { immediate: true })

const hasEnded = computed(() => poll.value.ended_at !== null)
const hasVoted = computed(() => !!own.value?.answers.length)
const rows = computed(() => readPollRows(poll.value, own.value))
const canSeeResults = computed(() => rows.value[0]?.votes !== null)
const mayVote = computed(() => !hasEnded.value && !chat.ownTimeout && chat.canInChannel(props.message.channel_id, 'read_message_history'))
/** Those who may delete it may also end it. */
const mayEnd = computed(() => !hasEnded.value && !chat.ownTimeout && canDeleteMessage(props.message))

const chosen = ref<number[]>([])
/** Voting, or looking at the results. By default whoever has not voted yet votes. */
const view = ref<'vote' | 'results' | null>(null)
const isVoting = computed(() => mayVote.value && (view.value ? view.value === 'vote' : !hasVoted.value))
const busy = ref(false)
const error = ref('')

const choose = (id: number, isChosen: boolean) => {
  if (!poll.value.multiple) chosen.value = [id]
  else chosen.value = isChosen ? [...chosen.value, id] : chosen.value.filter((entry) => entry !== id)
}
const run = async (action: () => Promise<unknown>) => {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
    view.value = null
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'This did not work'
  } finally {
    busy.value = false
  }
}
const send = (answers: number[]) => run(() => polls.vote(props.message, answers))
const takeBack = () => {
  chosen.value = []
  return send([])
}
const change = () => {
  chosen.value = [...own.value?.answers ?? []]
  view.value = 'vote'
}
const end = () => { if (confirm('End this poll now? Nobody can vote after that.')) void run(() => polls.end(props.message)) }

const votersText = computed(() => {
  const count = Math.max(poll.value.voters, own.value?.voters ?? 0)
  return `${count} ${count === 1 ? 'voter' : 'voters'}`
})
const endText = computed(() => {
  const { ended_at, ends_at } = poll.value
  if (ended_at) return 'Ended'
  if (!ends_at) return 'No end'
  return ends_at <= now.value ? 'Ends now' : `Ends ${formatRelative(ends_at, now.value)}`
})
const endTitle = computed(() => {
  const at = poll.value.ended_at ?? poll.value.ends_at
  return at ? formatDateTime(new Date(at)) : undefined
})
const linkClass = 'rounded-sm font-medium text-indigo-300 hover:text-white hover:underline disabled:opacity-50 phone:py-2.5'
</script>

<template>
  <section class="mt-1 w-full max-w-[28rem] rounded-xl border border-white/10 bg-zinc-900 p-4 phone:p-3" :aria-labelledby="`${name}-question`">
    <h3 :id="`${name}-question`" v-twemoji="poll.question" class="text-[15px] font-semibold leading-snug text-white [overflow-wrap:anywhere]"></h3>
    <p class="mt-1 text-xs text-zinc-400">
      {{ hasEnded ? 'This poll has ended' : poll.multiple ? 'Choose one or more answers' : 'Choose one answer' }}<template v-if="poll.anonymous"> · Anonymous</template>
    </p>

    <form v-if="isVoting" class="mt-3" @submit.prevent="send(chosen)">
      <fieldset class="space-y-1.5" :disabled="busy" :aria-labelledby="`${name}-question`">
        <label
          v-for="answer in rows"
          :key="answer.id"
          class="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-indigo-400"
          :class="chosen.includes(answer.id) ? 'border-indigo-400 bg-indigo-500/15' : 'border-transparent bg-zinc-800 hover:bg-zinc-700/70'"
        >
          <input
            :type="poll.multiple ? 'checkbox' : 'radio'"
            :name="name"
            :checked="chosen.includes(answer.id)"
            class="h-4 w-4 shrink-0 accent-indigo-500 outline-hidden"
            @change="choose(answer.id, ($event.target as HTMLInputElement).checked)"
          />
          <span v-if="answer.emoji" v-twemoji="answer.emoji" class="shrink-0 text-lg leading-none"></span>
          <span v-twemoji="answer.text" class="min-w-0 text-sm font-medium text-zinc-200 [overflow-wrap:anywhere]"></span>
        </label>
      </fieldset>
      <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <button type="submit" class="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-50" :disabled="busy || !chosen.length">Vote</button>
        <button v-if="hasVoted" type="button" :class="linkClass" @click="view = null">Cancel</button>
        <button v-else-if="canSeeResults" type="button" :class="linkClass" @click="view = 'results'">Show results</button>
        <span v-else class="text-zinc-500">{{ poll.results === 'voted' ? 'You see the results after voting' : 'The results come at the end' }}</span>
      </div>
    </form>

    <template v-else>
      <ul class="mt-3 space-y-1.5">
        <li
          v-for="answer in rows"
          :key="answer.id"
          class="relative overflow-hidden rounded-lg border bg-zinc-800"
          :class="answer.won ? 'border-green-400/60' : answer.own ? 'border-indigo-400/60' : 'border-transparent'"
        >
          <div v-if="answer.votes !== null" class="absolute inset-y-0 left-0 transition-[width] duration-500 motion-reduce:transition-none" :class="answer.won ? 'bg-green-500/25' : 'bg-indigo-500/25'" :style="{ width: `${answer.percent}%` }"></div>
          <div class="relative flex min-h-11 items-center gap-3 px-3 py-2">
            <span v-if="answer.emoji" v-twemoji="answer.emoji" class="shrink-0 text-lg leading-none"></span>
            <span class="min-w-0 flex-1 text-sm font-medium text-zinc-100 [overflow-wrap:anywhere]">
              <span v-twemoji="answer.text"></span>
              <span v-if="answer.own" class="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-indigo-300"><Check class="h-3.5 w-3.5" aria-hidden="true" />Your vote</span>
              <span v-if="answer.won" class="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-green-300"><Trophy class="h-3.5 w-3.5" aria-hidden="true" />Most votes</span>
            </span>
            <span v-if="answer.votes !== null" class="shrink-0 text-right text-xs tabular-nums text-zinc-300">
              <span class="block font-semibold text-zinc-100">{{ answer.percent }}%</span>
              <button v-if="!poll.anonymous && answer.votes" type="button" class="text-zinc-400 underline decoration-dotted underline-offset-2 hover:text-white phone:py-1.5" :aria-label="`Who voted for ${answer.text}`" @click="openPollVoters(message, answer.id)">{{ answer.votes }} {{ answer.votes === 1 ? 'vote' : 'votes' }}</button>
              <span v-else class="text-zinc-400">{{ answer.votes }} {{ answer.votes === 1 ? 'vote' : 'votes' }}</span>
            </span>
          </div>
        </li>
      </ul>
      <div v-if="mayVote || !canSeeResults" class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <button v-if="mayVote" type="button" :class="linkClass" @click="change">{{ hasVoted ? 'Change vote' : 'Vote' }}</button>
        <button v-if="mayVote && hasVoted" type="button" :class="linkClass" :disabled="busy" @click="takeBack">Take back</button>
        <span v-if="!canSeeResults" class="text-zinc-500">{{ poll.results === 'voted' ? 'Only those who voted see the results' : 'The results come at the end' }}</span>
      </div>
    </template>

    <p v-if="error" class="mt-2 text-xs text-red-400" role="alert">{{ error }}</p>
    <div class="mt-3 flex flex-wrap items-center gap-x-2 border-t border-white/5 pt-2.5 text-xs text-zinc-400">
      <span>{{ votersText }}</span><span aria-hidden="true">·</span><span :title="endTitle">{{ endText }}</span>
      <button v-if="mayEnd" type="button" class="ml-auto" :class="linkClass" :disabled="busy" @click="end">End poll</button>
    </div>
  </section>
</template>
