<script setup lang="ts">
import { computed } from 'vue'
import { Plus } from 'lucide-vue-next'
import { useSettingsPage } from '../../../composables/useSettingsPage'
import { useChatStore } from '../../../stores/chat'
import { type Choice, COMMUNITY_LIMITS as LIMITS, type QuestionsSettings } from '../../../utils/communitySettings'
import { moveEntry } from '../../../utils/moveEntry'
import { isAdminRoleKey, isAllUsersRoleKey } from '../../../utils/serverPermissions'
import SaveBar from '../SaveBar.vue'
import SettingsSwitch from '../user/SettingsSwitch.vue'
import ListMoveButtons from './ListMoveButtons.vue'
import ChoiceEditor from './questions/ChoiceEditor.vue'

const chat = useChatStore()
const page = useSettingsPage<QuestionsSettings & { roles: Record<string, string | null> }, QuestionsSettings>({
  get: 'get_questions_settings', save: 'save_questions_settings', answer: 'questions_settings',
  read: ({ enabled, questions }) => ({ enabled, questions })
})
const { loaded, form, dirty, saving, saved, error } = page

const roles = computed(() => chat.serverRoles.filter(({ key }) => !isAdminRoleKey(key) && !isAllUsersRoleKey(key))
  .map(({ id, name, color }) => ({ id, label: name, color, problem: loaded.value?.roles[id] ?? null })))
const problems = computed(() => roles.value.flatMap(({ problem }) => problem ?? []))
const channels = computed(() => chat.activeServerChannels.map(({ id, name, type }) => ({ id, label: type === 'text' ? `#${name}` : name })))

// Entries that the server does not know yet get their real id from it.
const newChoice = (): Choice => ({ id: crypto.randomUUID(), label: '', description: '', role_ids: [], channel_ids: [] })
const addQuestion = () => form.value?.questions.push({ id: crypto.randomUUID(), title: '', multiple: false, required: false, choices: [newChoice(), newChoice()] })
</script>

<template>
  <div v-if="!form" class="text-sm text-zinc-400" role="status">{{ error || 'Loading…' }}</div>
  <div v-else class="max-w-3xl space-y-5 pb-6">
    <section class="space-y-3 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4">
      <SettingsSwitch v-model="form.enabled" label="Ask new members a few questions" description="Their answers give them roles. Every member can change the answers later under “Roles & channels”." />
      <p class="text-sm text-zinc-400">Which channels somebody sees depends only on their roles. To hide a channel from those who did not choose it, take “View channels” from everybody there and give it to the role.</p>
    </section>

    <section v-for="(question, index) in form.questions" :key="question.id" class="space-y-4 rounded-xl border border-white/5 bg-zinc-900 p-5 phone:p-4" :aria-label="`Question ${index + 1}`">
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-sm font-semibold text-white">Question {{ index + 1 }}</h4>
        <ListMoveButtons :name="`question ${index + 1}`" :first="index === 0" :last="index === form.questions.length - 1" @move="moveEntry(form.questions, index, $event)" @remove="form.questions.splice(index, 1)" />
      </div>
      <input v-model="question.title" type="text" :maxlength="LIMITS.title" :aria-label="`Text of question ${index + 1}`" placeholder="What are you here for?" class="w-full rounded-lg border border-white/10 bg-zinc-950 p-2.5 text-sm font-medium text-white placeholder:text-zinc-600 focus:border-indigo-500/50 focus:outline-hidden focus:ring-1 focus:ring-indigo-500/50" />
      <SettingsSwitch v-model="question.multiple" label="Several answers are possible" />
      <SettingsSwitch v-model="question.required" label="Needs an answer" />
      <div v-for="(choice, choiceIndex) in question.choices" :key="choice.id" class="rounded-lg border border-white/5 bg-zinc-950/50 p-3">
        <div class="mb-2 flex items-center justify-between gap-2">
          <p class="text-xs font-bold uppercase tracking-wider text-zinc-400">Answer {{ choiceIndex + 1 }}</p>
          <ListMoveButtons :name="`answer ${choiceIndex + 1}`" :first="choiceIndex === 0" :last="choiceIndex === question.choices.length - 1" @move="moveEntry(question.choices, choiceIndex, $event)" @remove="question.choices.splice(choiceIndex, 1)" />
        </div>
        <ChoiceEditor v-model="question.choices[choiceIndex]!" :number="choiceIndex + 1" :roles="roles" :channels="channels" />
      </div>
      <button v-if="question.choices.length < LIMITS.choices" type="button" class="flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-indigo-300 hover:bg-zinc-800 hover:text-indigo-200 touch:min-h-11" @click="question.choices.push(newChoice())"><Plus class="h-4 w-4" />Add answer</button>
    </section>
    <button v-if="form.questions.length < LIMITS.questions" type="button" class="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 text-sm font-medium text-zinc-300 hover:border-white/30 hover:text-white" @click="addQuestion"><Plus class="h-4 w-4" />Add question</button>

    <details v-if="problems.length" class="rounded-xl border border-white/5 bg-zinc-900 px-5 py-3 text-sm text-zinc-400 phone:px-4">
      <summary class="cursor-pointer font-medium text-zinc-300">Why some roles cannot be chosen</summary>
      <ul class="mt-2 list-disc space-y-1 pl-5"><li v-for="problem in problems" :key="problem">{{ problem }}.</li></ul>
    </details>
    <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="page.save" @discard="page.discard" />
  </div>
</template>
