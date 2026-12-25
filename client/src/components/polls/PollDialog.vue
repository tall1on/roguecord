<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Plus, Smile, X } from 'lucide-vue-next'
import { useChatStore, type Channel } from '../../stores/chat'
import { getPollProblem, MAX_ANSWER, MAX_ANSWERS, MAX_QUESTION, MIN_ANSWERS, POLL_LENGTHS, RESULT_LABELS, type PollResults } from '../../utils/polls'
import EmojiPickerPanel, { preloadEmojiPicker } from '../common/EmojiPickerPanel.vue'
import ActionDialog from '../dialogs/ActionDialog.vue'
import DialogField from '../dialogs/DialogField.vue'
import SettingsSwitch from '../settings/user/SettingsSwitch.vue'

const props = defineProps<{ channel: Channel }>()
const emit = defineEmits<{ close: [] }>()

const chat = useChatStore()
let nextKey = 0
const createAnswer = () => ({ key: nextKey++, text: '', emoji: null as string | null })
const question = ref('')
const answers = ref([createAnswer(), createAnswer()])
const length = ref<number | null>(24 * 3600)
const multiple = ref(false)
const anonymous = ref(false)
const results = ref<PollResults>('always')
const picking = ref<number | null>(null)
const list = ref<HTMLElement | null>(null)

const problem = computed(() => getPollProblem(question.value, answers.value))
const focusAnswer = async (index: number) => {
  await nextTick()
  list.value?.querySelectorAll<HTMLInputElement>('input[type="text"]')[index]?.focus()
}
const add = () => {
  if (answers.value.length >= MAX_ANSWERS) return
  answers.value.push(createAnswer())
  void focusAnswer(answers.value.length - 1)
}
const remove = (index: number) => {
  answers.value.splice(index, 1)
  picking.value = null
  void focusAnswer(Math.min(index, answers.value.length - 1))
}
/** Enter goes on to the next answer instead of sending. */
const next = (index: number) => {
  if (index < answers.value.length - 1) void focusAnswer(index + 1)
  else if (answers.value[index]!.text.trim()) add()
}

const create = () => {
  if (problem.value) throw new Error(problem.value)
  return chat.request('create_poll', {
    channel_id: props.channel.id, question: question.value, answers: answers.value.map(({ text, emoji }) => ({ text, emoji })), duration_seconds: length.value,
    multiple: multiple.value, anonymous: anonymous.value, results: results.value
  }, ({ type, payload }) => type === 'poll_created' && payload.channel_id === props.channel.id ? true : null)
}
const buttonClass = 'grid h-10 w-10 shrink-0 place-items-center rounded-lg text-zinc-400 transition-colors enabled:hover:bg-zinc-800 enabled:hover:text-white disabled:opacity-40 phone:h-11 phone:w-11'
</script>

<template>
  <ActionDialog title="Create poll" :description="`For everybody in #${channel.name}. It cannot be changed later.`" action="Create poll" :run="async () => create()" @close="emit('close')">
    <DialogField v-slot="{ id, fieldClass }" label="Question">
      <textarea :id="id" v-model="question" autofocus rows="2" :maxlength="MAX_QUESTION" placeholder="What do you want to ask?" :class="fieldClass" class="resize-none" />
    </DialogField>

    <fieldset>
      <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Answers</legend>
      <ul ref="list" class="space-y-2">
        <li v-for="(answer, index) in answers" :key="answer.key">
          <div class="flex items-center gap-1 rounded-lg border border-white/5 bg-zinc-900 focus-within:ring-1 focus-within:ring-indigo-500">
            <button
              type="button"
              :class="buttonClass"
              :aria-label="answer.emoji ? `Change the emoji of answer ${index + 1}` : `Add an emoji to answer ${index + 1}`"
              :aria-expanded="picking === answer.key"
              @pointerenter="preloadEmojiPicker"
              @focus="preloadEmojiPicker"
              @click="picking = picking === answer.key ? null : answer.key"
            >
              <span v-if="answer.emoji" v-twemoji="answer.emoji" class="text-lg leading-none"></span>
              <Smile v-else class="h-4 w-4" />
            </button>
            <input
              v-model="answer.text"
              type="text"
              :maxlength="MAX_ANSWER"
              :placeholder="`Answer ${index + 1}`"
              :aria-label="`Answer ${index + 1}`"
              class="min-w-0 flex-1 bg-transparent py-2.5 text-sm font-medium text-white outline-hidden placeholder:text-zinc-600"
              @keydown.enter.prevent="!$event.isComposing && next(index)"
            />
            <button type="button" :class="buttonClass" :aria-label="`Remove answer ${index + 1}`" :disabled="answers.length <= MIN_ANSWERS" @click="remove(index)"><X class="h-4 w-4" /></button>
          </div>
          <EmojiPickerPanel
            v-if="picking === answer.key"
            open
            class="static! mt-2 w-full!"
            :action="answer.emoji ? 'Clear' : 'Close'"
            @action="answer.emoji = null; picking = null"
            @select="answer.emoji = $event.i; picking = null"
          />
        </li>
      </ul>
      <button v-if="answers.length < MAX_ANSWERS" type="button" class="mt-2 flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium text-indigo-300 hover:bg-zinc-900 hover:text-white phone:min-h-11" @click="add"><Plus class="h-4 w-4" />Add answer</button>
    </fieldset>

    <div class="grid grid-cols-2 gap-3">
      <DialogField v-slot="{ id, fieldClass }" label="Open for">
        <select :id="id" v-model="length" :class="fieldClass"><option v-for="[label, seconds] in POLL_LENGTHS" :key="label" :value="seconds">{{ label }}</option></select>
      </DialogField>
      <DialogField v-slot="{ id, fieldClass }" label="Show results">
        <select :id="id" v-model="results" :class="fieldClass"><option v-for="(label, value) in RESULT_LABELS" :key="value" :value="value">{{ label }}</option></select>
      </DialogField>
    </div>
    <SettingsSwitch v-model="multiple" label="Several answers" description="Everybody can choose more than one." />
    <SettingsSwitch v-model="anonymous" label="Anonymous" description="Nobody can see who voted for what, not even admins." />
  </ActionDialog>
</template>
