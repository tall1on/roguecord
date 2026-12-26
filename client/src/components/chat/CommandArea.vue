<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useSlashCommandStore } from '../../stores/slashCommands'

/** Above the input: the command being filled in, and what came of others. */
const props = defineProps<{ channelId: string }>()

const CommandForm = defineAsyncComponent(() => import('./CommandForm.vue'))
const CommandRuns = defineAsyncComponent(() => import('./CommandRuns.vue'))
const commands = useSlashCommandStore()
const runs = computed(() => commands.runs.filter(({ channelId }) => channelId === props.channelId))
const draft = computed(() => commands.draft?.channelId === props.channelId ? commands.draft.command : null)

const close = () => {
  commands.draft = null
  document.querySelector<HTMLElement>('[data-message-composer] textarea')?.focus()
}
</script>

<template>
  <div v-if="runs.length || draft" class="shrink-0 space-y-2 px-4 pb-2 phone:px-3">
    <CommandRuns v-if="runs.length" :channel-id="channelId" :runs="runs" />
    <CommandForm v-if="draft" :key="`${draft.bot_id}/${draft.name}`" :channel-id="channelId" :command="draft" @close="close" />
  </div>
</template>
