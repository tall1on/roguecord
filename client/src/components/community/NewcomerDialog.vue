<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useCommunityStore } from '../../stores/community'
import { goToChannel } from '../../ui/navigation'
import { errorText } from '../../utils/accessTypes'
import { getChannelIcon } from '../../utils/channelTypes'
import DialogFrame from '../ui/DialogFrame.vue'
import QuestionsForm from './QuestionsForm.vue'

/** What new members see, one step after the other. It closes by itself when nothing is left. */
const chat = useChatStore()
const community = useCommunityStore()
const step = computed(() => community.nextStep)
const state = computed(() => community.state)
const serverName = computed(() => chat.server?.title || 'this server')

const answers = ref<string[]>([...state.value.questions?.answers ?? []])
const form = ref<InstanceType<typeof QuestionsForm> | null>(null)
const canSkip = computed(() => !state.value.questions?.questions.some(({ required }) => required))
const channels = computed(() => state.value.welcome?.channels.flatMap(({ id, description }) => {
  const channel = chat.channels.find((entry) => entry.id === id)
  return channel ? [{ channel, description }] : []
}) ?? [])

const waiting = ref(false)
const error = ref('')
watch(step, () => { error.value = '' })
const send = async (type: string, payload: object, done: string) => {
  if (waiting.value) return
  waiting.value = true
  error.value = ''
  try {
    await chat.request(type, payload, (message) => message?.type === 'step_finished' && message.payload?.step === done ? true : null)
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    waiting.value = false
  }
}
const accept = () => send('accept_rules', { version: state.value.rules?.version }, 'rules')
const answer = () => send('answer_questions', { choice_ids: answers.value }, 'questions')
const finish = (which: 'questions' | 'welcome') => send('finish_step', { step: which }, which)
const close = () => step.value === 'welcome' ? finish('welcome') : community.isPostponed = true
const open = (channelId: string) => {
  goToChannel(channelId)
  void finish('welcome')
}

const TITLES = { rules: 'The rules', questions: 'Tell us about you', welcome: 'Welcome' }
const title = computed(() => step.value === 'welcome' ? `Welcome to ${serverName.value}` : step.value === 'rules' ? `The rules of ${serverName.value}` : TITLES[step.value ?? 'questions'])
const description = computed(() => step.value === 'rules' ? 'Accept them to write, react and talk here. Until then you can only read.'
  : step.value === 'questions' ? 'Your answers give you roles. You can change them later: right-click or long-press the channel list and choose “Roles & channels”, or look in your settings.' : '')
const mainClass = 'min-h-10 rounded-lg bg-indigo-600 px-5 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60 touch:min-h-11'
const otherClass = 'min-h-10 px-3 text-sm font-medium text-zinc-400 transition-colors hover:text-white touch:min-h-11'
</script>

<template>
  <DialogFrame v-if="step" :title="title" :description="description" width="w-[34rem]" @close="close">
    <ol v-if="step === 'rules'" class="space-y-3">
      <li v-for="(rule, index) in state.rules!.rules" :key="index" class="flex gap-3 rounded-lg bg-zinc-900 p-3 text-sm text-zinc-200">
        <span class="shrink-0 font-bold text-indigo-300">{{ index + 1 }}.</span>
        <span class="min-w-0 whitespace-pre-wrap break-words">{{ rule }}</span>
      </li>
    </ol>
    <QuestionsForm v-else-if="step === 'questions'" ref="form" v-model="answers" :questions="state.questions!.questions" />
    <div v-else class="space-y-4">
      <p v-if="state.welcome!.description" class="whitespace-pre-wrap break-words text-sm text-zinc-300">{{ state.welcome!.description }}</p>
      <ul v-if="channels.length" class="space-y-2">
        <li v-for="{ channel, description: text } in channels" :key="channel.id">
          <button type="button" class="flex w-full items-center gap-3 rounded-lg border border-white/5 bg-zinc-900 p-3 text-left transition-colors hover:border-white/15" @click="open(channel.id)">
            <component :is="getChannelIcon(channel.type)" class="h-5 w-5 shrink-0 text-zinc-400" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-semibold text-white">{{ channel.name }}</span>
              <span v-if="text" class="block break-words text-xs text-zinc-400">{{ text }}</span>
            </span>
            <ChevronRight class="h-4 w-4 shrink-0 text-zinc-500" />
          </button>
        </li>
      </ul>
    </div>
    <p v-if="error" class="mt-4 text-sm text-rose-300" role="alert">{{ error }}</p>
    <template #actions>
      <template v-if="step === 'rules'">
        <button type="button" :class="otherClass" @click="close">Only read for now</button>
        <button type="button" :class="mainClass" :disabled="waiting" @click="accept">I accept these rules</button>
      </template>
      <template v-else-if="step === 'questions'">
        <button type="button" :class="otherClass" @click="canSkip ? finish('questions') : close()">{{ canSkip ? 'Skip' : 'Later' }}</button>
        <button type="button" :class="mainClass" :disabled="waiting || !form?.isComplete" @click="answer">Save</button>
      </template>
      <button v-else type="button" :class="mainClass" :disabled="waiting" @click="finish('welcome')">Look around</button>
    </template>
  </DialogFrame>
</template>
