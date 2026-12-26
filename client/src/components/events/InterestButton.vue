<script setup lang="ts">
import { computed, ref } from 'vue'
import { Bell, BellRing } from 'lucide-vue-next'
import { useChatStore } from '../../stores/chat'
import { useEventsStore } from '../../stores/events'
import { isOpenEvent, type ServerEvent } from '../../utils/events'

const props = defineProps<{ event: ServerEvent }>()
const emit = defineEmits<{ problem: [text: string] }>()
const chat = useChatStore()
const events = useEventsStore()
const isInterested = computed(() => events.interestedIds.has(props.event.id))
const busy = ref(false)
const toggle = async () => {
  if (busy.value) return
  busy.value = true
  emit('problem', '')
  try {
    await events.setInterest(props.event, !isInterested.value)
  } catch (reason) {
    emit('problem', reason instanceof Error ? reason.message : 'This did not work')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    v-if="isOpenEvent(event)"
    type="button"
    class="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 phone:min-h-11"
    :class="isInterested ? 'bg-indigo-600 text-white hover:bg-indigo-500' : 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'"
    :aria-pressed="isInterested"
    :disabled="busy || !!chat.ownTimeout"
    title="You are told when it starts"
    @click="toggle"
  >
    <component :is="isInterested ? BellRing : Bell" class="h-4 w-4" />Interested
  </button>
</template>
