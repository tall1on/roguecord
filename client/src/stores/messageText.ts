import { defineStore } from 'pinia'
import { computed } from 'vue'
import { createMentionDirectory, decodeMentions, encodeMentions, type MentionNames } from '../utils/mentions'
import { toPlainText } from '../utils/messageText'
import { isAllUsersRoleKey } from '../utils/serverPermissions'
import { useChatStore } from './chat'
import { useExpressionsStore } from './expressions'

const TOKEN = /<(@[&!]?|#|a?:\w{2,32}:)([\w-]{1,64})>/g

/** The names behind the ids in messages: for showing them, for typing them and for text without markup. */
export const useMessageTextStore = defineStore('messageText', () => {
  const chat = useChatStore()
  const expressions = useExpressionsStore()

  /** The server's own accounts write messages, but nobody can mention them. */
  const members = computed(() => chat.users.filter(({ role }) => role !== 'system' && role !== 'bot'))
  const usersById = computed(() => new Map(chat.users.map((user) => [user.id, user])))
  const rolesById = computed(() => new Map(chat.serverRoles.map((role) => [role.id, role])))
  const channelsById = computed(() => new Map(chat.channels.map((channel) => [channel.id, channel])))
  const mentionableRoles = computed(() => chat.serverRoles.filter(({ key }) => !isAllUsersRoleKey(key)))
  const directory = computed(() => createMentionDirectory(
    members.value.map(({ id, username }) => ({ id, name: username })), mentionableRoles.value, chat.channels, expressions.emojis))

  /** The names of everything that these texts mention, for the functions that build HTML or text from them. */
  const namesIn = (contents: readonly string[]): MentionNames => {
    const names: MentionNames = { users: new Map(), roles: new Map(), channels: new Map(), emojis: new Map() }
    for (const content of contents) {
      for (const [, sign, id] of content.matchAll(TOKEN)) {
        if (sign === '#') {
          const channel = channelsById.value.get(id!)
          if (channel) names.channels.set(id!, channel.name)
          else chat.askForThread(id!)
        } else if (sign === '@&') {
          const role = rolesById.value.get(id!)
          if (role) names.roles.set(id!, { name: role.name, color: role.color })
        } else if (sign!.endsWith(':')) {
          const emoji = expressions.get('emoji', id!)
          if (emoji) names.emojis!.set(id!, { name: emoji.name, url: emoji.url })
        } else if (!names.users.has(id!)) {
          const user = usersById.value.get(id!)
          if (user) names.users.set(id!, { name: user.username, color: chat.getPrimaryServerRole(user)?.color ?? null })
        }
      }
    }
    return names
  }

  /**
   * A message without markup and with names instead of ids. `preview` is for replies, notifications and the like:
   * a single line that keeps spoilers secret.
   */
  const toPlain = (content: string, options?: { preview?: boolean }) => toPlainText(content, namesIn([content]), options)

  /** What somebody typed or picked, with ids instead of names, as it is sent. */
  const toStored = (text: string) => encodeMentions(text, directory.value)

  /** The other way round, to edit a message that was sent. */
  const toEditable = (content: string) => decodeMentions(content, directory.value)

  return { members, mentionableRoles, directory, namesIn, toPlain, toStored, toEditable }
})
