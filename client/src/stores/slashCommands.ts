import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { SlashCommand } from '../utils/slashCommands'
import { useChatStore, type Message } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'

/** A command that was used and what came of it. Only this client knows it, so it is gone after a reload. */
export type CommandRun = {
  id: string
  channelId: string
  botId: string
  name: string
  state: 'waiting' | 'answered' | 'failed'
  /** Why it failed. */
  problem?: string
  /** An answer only this member sees. */
  message?: Message
}

const MAX_RUNS = 20

/** The commands of bots: which there are, the one being filled in, and those that wait for an answer. */
export const useSlashCommandStore = defineStore('slashCommands', () => {
  const chat = useChatStore()
  const lists = shallowRef<Record<string, SlashCommand[]>>({})
  /** The command whose options are being filled in, and where. */
  const draft = shallowRef<{ channelId: string; command: SlashCommand } | null>(null)
  const runs = ref<CommandRun[]>([])
  /** Older servers do not say who is a bot. */
  const supported = computed(() => chat.currentUser?.is_bot !== undefined)

  const commandsOf = (channelId: string): SlashCommand[] => lists.value[channelId] ?? []
  /** Asks again each time, because bots come and go. */
  const load = (channelId: string) => { if (supported.value) chat.send('get_commands', { channel_id: channelId }) }

  const use = (channelId: string, command: SlashCommand, options: Record<string, string | number | boolean>) => {
    const requestId = crypto.randomUUID()
    return chat.request('use_command', { channel_id: channelId, bot_id: command.bot_id, name: command.name, options, request_id: requestId },
      ({ type, payload }) => type === 'command_sent' && payload.request_id === requestId ? true : null)
  }

  const change = (id: string, changes: Partial<CommandRun>) => {
    runs.value = runs.value.map((run) => run.id === id ? { ...run, ...changes } : run)
  }
  const dismiss = (id: string) => { runs.value = runs.value.filter((run) => run.id !== id) }

  const listen = () => {
    onServerEvent('commands_list', ({ channel_id, commands }) => {
      if (Array.isArray(commands)) lists.value = { ...lists.value, [channel_id]: commands }
    })
    onServerEvent('command_sent', ({ id, bot_id, name, channel_id }) => {
      runs.value = [...runs.value, { id, botId: bot_id, name, channelId: channel_id, state: 'waiting' as const }].slice(-MAX_RUNS)
    })
    onServerEvent('command_answer', ({ id, message }) => {
      // Everybody sees a public answer in the channel.
      if (message) change(id, { state: 'answered', message: chat.normalizeIncomingMessage(message) })
      else dismiss(id)
    })
    onServerEvent('command_failed', ({ id, message }) => change(id, { state: 'failed', problem: message }))
    // The answers went to the connection that is gone.
    onServerEvent('authenticated', () => {
      for (const run of runs.value) if (run.state === 'waiting') change(run.id, { state: 'failed', problem: `The connection was lost, so the answer to /${run.name} is unknown.` })
    })
    onServerReset(() => {
      lists.value = {}
      runs.value = []
      draft.value = null
    })
  }

  return { commandsOf, load, draft, use, runs, dismiss, listen }
})
