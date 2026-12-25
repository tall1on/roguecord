<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { useCommunityStore } from '../../../stores/community'
import { errorText } from '../../../utils/accessTypes'
import QuestionsForm from '../../community/QuestionsForm.vue'
import SaveBar from '../SaveBar.vue'

const chat = useChatStore()
const community = useCommunityStore()
const stored = computed(() => community.state.questions?.answers ?? [])
const answers = ref<string[]>([])
// Other news of the server must not undo what is being chosen.
watch(() => stored.value.join(), () => { answers.value = [...stored.value] }, { immediate: true })
const dirty = computed(() => [...answers.value].sort().join() !== [...stored.value].sort().join())
const form = ref<InstanceType<typeof QuestionsForm> | null>(null)

const saving = ref(false)
const saved = ref(false)
const error = ref('')
const save = async () => {
  if (saving.value) return
  if (!form.value?.isComplete) { error.value = 'One of the questions needs an answer.'; return }
  saving.value = true
  saved.value = false
  error.value = ''
  try {
    await chat.request('answer_questions', { choice_ids: answers.value }, (message) => message?.type === 'step_finished' && message.payload?.step === 'questions' ? true : null)
    saved.value = true
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    saving.value = false
  }
}
const discard = () => {
  answers.value = [...stored.value]
  error.value = ''
}
</script>

<template>
  <div v-if="community.state.questions" class="max-w-2xl pb-6">
    <p class="mb-5 text-sm text-zinc-400">These answers are for {{ chat.server?.title || 'this server' }}. Other servers have their own questions.</p>
    <QuestionsForm ref="form" v-model="answers" :questions="community.state.questions.questions" />
    <SaveBar :dirty="dirty" :saving="saving" :saved="saved" :error="error" @save="save" @discard="discard" />
  </div>
</template>
