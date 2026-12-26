<script setup lang="ts">
import { computed } from 'vue'
import { EyeOff, LoaderCircle, TriangleAlert, X } from 'lucide-vue-next'
import { useMessageEntries } from '../../composables/useMessageEntries'
import { useChatStore } from '../../stores/chat'
import { useSlashCommandStore, type CommandRun } from '../../stores/slashCommands'
import MessageItem from './MessageItem.vue'

/** Commands that wait for an answer, went wrong, or were answered only to this member. */
const props = defineProps<{ channelId: string; runs: CommandRun[] }>()

const chat = useChatStore()
const commands = useSlashCommandStore()
const botName = (id: string) => chat.users.find((user) => user.id === id)?.username ?? 'The bot'
const entries = useMessageEntries(() => `command-answers:${props.channelId}`, () => props.runs.flatMap(({ message }) => message ?? []))
const entriesById = computed(() => new Map(entries.value.flatMap((entry) => entry.type === 'message' ? [[entry.messageId, entry] as const] : [])))
</script>

<template>
  <ul class="custom-scrollbar max-h-[35vh] space-y-2 overflow-y-auto" aria-live="polite" aria-label="Commands">
    <li v-for="run in runs" :key="run.id" class="relative rounded-lg border border-white/5 bg-zinc-900/60 py-2 pl-3 pr-10 text-sm">
      <p v-if="run.state === 'waiting'" class="flex items-center gap-2 text-zinc-400"><LoaderCircle class="h-4 w-4 shrink-0 animate-spin" />{{ botName(run.botId) }} is working on /{{ run.name }}</p>
      <p v-else-if="run.state === 'failed'" class="flex items-center gap-2 text-amber-300"><TriangleAlert class="h-4 w-4 shrink-0" />{{ run.problem }}</p>
      <template v-else>
        <MessageItem v-if="entriesById.get(run.message!.id)" :entry="entriesById.get(run.message!.id)!" />
        <p class="mt-1 flex items-center gap-1.5 text-xs text-zinc-500"><EyeOff class="h-3.5 w-3.5 shrink-0" />Only you can see this</p>
      </template>
      <button v-if="run.state !== 'waiting'" type="button" class="absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white touch:h-9 touch:w-9" :aria-label="`Dismiss the answer to /${run.name}`" @click="commands.dismiss(run.id)"><X class="h-4 w-4" /></button>
    </li>
  </ul>
</template>
