<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../stores/chat'
import type { Choice, Question } from '../../utils/communitySettings'

/** The questions of the server, with the ids of the chosen answers. */
const props = defineProps<{ questions: Question[] }>()
const answers = defineModel<string[]>({ required: true })

const chat = useChatStore()
const chosen = computed(() => new Set(answers.value))
const idsOf = (question: Question) => question.choices.map(({ id }) => id)
const without = (ids: string[]) => answers.value.filter((id) => !ids.includes(id))
const pick = (question: Question, id: string) => {
  if (!question.multiple) answers.value = [...without(idsOf(question)), id]
  else answers.value = chosen.value.has(id) ? without([id]) : [...answers.value, id]
}
const hasAnswer = (question: Question) => question.choices.some(({ id }) => chosen.value.has(id))
/** Names of what a choice brings. Roles that are gone have none. */
const bringsOf = (choice: Choice) => [
  ...choice.role_ids.flatMap((id) => { const role = chat.serverRoles.find((entry) => entry.id === id); return role ? [{ id, name: role.name, color: role.color || '#71717a' }] : [] }),
  ...choice.channel_ids.flatMap((id) => { const channel = chat.channels.find((entry) => entry.id === id); return channel ? [{ id, name: `#${channel.name}`, color: null }] : [] })
]
defineExpose({ isComplete: computed(() => props.questions.every((question) => !question.required || hasAnswer(question))) })
</script>

<template>
  <div class="space-y-6">
    <fieldset v-for="question in questions" :key="question.id" class="min-w-0">
      <legend class="mb-1 w-full break-words text-sm font-semibold text-white">{{ question.title }}</legend>
      <p class="mb-2 flex min-h-5 items-center gap-3 text-xs text-zinc-500">
        {{ question.multiple ? 'Choose as many as you like' : 'Choose one' }}{{ question.required ? '' : ', or none' }}
        <button v-if="!question.required && !question.multiple && hasAnswer(question)" type="button" class="font-medium text-indigo-300 hover:text-indigo-200 touch:min-h-11" @click="answers = without(idsOf(question))">Clear</button>
      </p>
      <div class="space-y-2">
        <label v-for="choice in question.choices" :key="choice.id" class="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors focus-within:ring-1 focus-within:ring-indigo-500" :class="chosen.has(choice.id) ? 'border-indigo-500/50 bg-indigo-500/10' : 'border-white/5 bg-zinc-900 hover:border-white/15'">
          <input :type="question.multiple ? 'checkbox' : 'radio'" :name="question.id" :checked="chosen.has(choice.id)" class="mt-0.5 size-4 shrink-0 accent-indigo-500" @change="pick(question, choice.id)" />
          <span class="min-w-0">
            <span class="block break-words text-sm font-medium text-white">{{ choice.label }}</span>
            <span v-if="choice.description" class="mt-0.5 block break-words text-xs text-zinc-400">{{ choice.description }}</span>
            <span v-if="bringsOf(choice).length" class="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-400">
              <span v-for="entry in bringsOf(choice)" :key="entry.id" class="flex min-w-0 items-center gap-1.5">
                <span v-if="entry.color" class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: entry.color }"></span><span class="truncate">{{ entry.name }}</span>
              </span>
            </span>
          </span>
        </label>
      </div>
    </fieldset>
  </div>
</template>
