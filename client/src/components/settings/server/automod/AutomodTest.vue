<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { useChatStore } from '../../../../stores/chat'
import { errorText } from '../../../../utils/accessTypes'
import { type AutomodHit, type AutomodRule, describeActions } from '../../../../utils/automodRules'
import { MAX_MESSAGE_LENGTH } from '../../../../utils/messageText'
import DialogField from '../../../dialogs/DialogField.vue'

/** Tries a text with one rule as it is in the form, or with all that are on. */
const props = defineProps<{ rule?: Pick<AutomodRule, 'kind' | 'config'>; hint: string }>()
const chat = useChatStore()
const text = ref('')
const hits = ref<AutomodHit[] | null>(null)
const error = ref('')
let latest = ''
let timer: ReturnType<typeof setTimeout> | undefined

const test = async () => {
  const request_id = latest = crypto.randomUUID()
  if (!text.value.trim()) { hits.value = null; error.value = ''; return }
  try {
    const found = await chat.request('test_automod', { content: text.value, rule: props.rule, request_id }, (message) =>
      message?.type === 'automod_test' && message.payload?.request_id === request_id ? message.payload.hits as AutomodHit[] : null)
    if (latest === request_id) { hits.value = found; error.value = '' }
  } catch (reason) {
    if (latest === request_id) { hits.value = null; error.value = errorText(reason) }
  }
}
watch([text, () => JSON.stringify(props.rule)], () => { clearTimeout(timer); timer = setTimeout(test, 300) })
onUnmounted(() => clearTimeout(timer))
defineExpose({ test })
</script>

<template>
  <div>
    <DialogField v-slot="{ id, fieldClass }" label="Test a text" :hint="hint">
      <textarea :id="id" v-model="text" rows="2" :maxlength="MAX_MESSAGE_LENGTH" :class="fieldClass" class="border-white/10! bg-zinc-950!" />
    </DialogField>
    <div class="mt-2 text-sm" aria-live="polite">
      <p v-if="error" class="text-rose-300">{{ error }}</p>
      <p v-else-if="hits && !hits.length" class="text-emerald-300">Nothing found. This text is fine.</p>
      <ul v-else-if="hits" class="space-y-1">
        <li v-for="hit in hits" :key="hit.rule_id" class="break-words text-amber-200">
          <template v-if="rule"><template v-if="hit.found">Finds “{{ hit.found }}”. </template>{{ hit.reason }}.</template>
          <template v-else><strong>{{ hit.name }}</strong><template v-if="hit.found"> finds “{{ hit.found }}” and</template> {{ describeActions(hit) }}.</template>
        </li>
      </ul>
    </div>
  </div>
</template>
