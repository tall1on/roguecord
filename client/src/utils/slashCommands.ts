import type { SuggestionCandidate, SuggestionTrigger } from './composerSuggestions'

export type CommandOption = {
  name: string
  description: string
  type: 'string' | 'integer' | 'number' | 'boolean' | 'user' | 'channel' | 'role'
  required: boolean
}
export type SlashCommand = { bot_id: string; name: string; description: string; options: CommandOption[]; online: boolean }

/** A command is only what a message begins with. */
export const findCommandTrigger = (text: string, cursor: number): SuggestionTrigger | null => {
  const match = /^\/([\p{L}\p{N}_-]{0,32})$/u.exec(text.slice(0, cursor))
  return match && { sign: '/', query: match[1]!, start: 0 }
}

export const toCommandCandidates = (
  commands: readonly SlashCommand[], botName: (id: string) => string, use: (command: SlashCommand) => void
): SuggestionCandidate[] => commands.map((command) => ({
  key: `${command.bot_id}/${command.name}`,
  name: command.name,
  insert: '',
  detail: `${command.description} · ${botName(command.bot_id)}${command.online ? '' : ' (offline)'}`,
  online: command.online,
  kind: 'command',
  run: () => use(command)
}))

/** What is in the fields, the way the server wants it. Empty fields are left out. */
export const readCommandValues = (options: readonly CommandOption[], values: Readonly<Record<string, string>>): Record<string, string | number | boolean> => {
  const result: Record<string, string | number | boolean> = {}
  for (const { name, type } of options) {
    const value = values[name]?.trim()
    if (!value) continue
    result[name] = type === 'integer' || type === 'number' ? Number(value) : type === 'boolean' ? value === 'true' : value
  }
  return result
}
