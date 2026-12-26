<script setup lang="ts">
import { BadgeCheck } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../stores/chat'
import { safetyNumber } from '../../utils/safetyNumber'
import DialogFrame from '../ui/DialogFrame.vue'

const props = defineProps<{ person: string; name: string }>()
const emit = defineEmits<{ close: [] }>()
const chat = useChatStore()
const { inbox } = chat
const groups = ref<string[]>([])
const isVerified = computed(() => inbox.isVerified(props.person))

onMounted(async () => { groups.value = await safetyNumber(chat.identityInfo?.fingerprint ?? '', props.person) })
const setVerified = (verified: boolean) => {
  inbox.submit({ type: 'person', person: props.person, value: { verified } })
  if (verified) emit('close')
}
</script>

<template>
  <DialogFrame title="Safety number" :description="`Compare these digits with ${name}, in person or in a call where you know the voice. Both of you see the same.`" @close="emit('close')">
    <div class="grid grid-cols-4 gap-x-4 gap-y-3 rounded-xl border border-white/5 bg-zinc-900 p-5 text-center font-mono text-lg text-white phone:grid-cols-3" role="group" aria-label="Safety number" data-no-twemoji>
      <span v-for="(group, index) in groups" :key="index" class="select-all">{{ group }}</span>
    </div>
    <p v-if="isVerified" class="mt-4 flex items-center gap-2 text-sm text-emerald-300"><BadgeCheck class="h-4 w-4 shrink-0" /> You marked this person as verified.</p>
    <p class="mt-4 text-sm text-zinc-400">If the numbers are the same, nobody can read along or write in {{ name }}’s name, not even a server. If they are not, somebody else is behind this name, or one of you has a new identity.</p>
    <template #actions>
      <button type="button" class="px-2 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-white" @click="emit('close')">Close</button>
      <button v-if="isVerified" type="button" class="rounded-lg bg-zinc-800 px-5 py-2 font-medium text-white hover:bg-zinc-700" @click="setVerified(false)">Not verified anymore</button>
      <button v-else type="button" class="rounded-lg bg-indigo-600 px-5 py-2 font-medium text-white hover:bg-indigo-500" @click="setVerified(true)">They are the same</button>
    </template>
  </DialogFrame>
</template>
