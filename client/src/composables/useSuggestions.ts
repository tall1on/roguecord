import { computed, ref, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { useExpressionsStore } from '../stores/expressions'
import { useMessageTextStore } from '../stores/messageText'
import { useSlashCommandStore } from '../stores/slashCommands'
import { findSuggestionTrigger, rankSuggestions, type SuggestionCandidate, type SuggestionTrigger } from '../utils/composerSuggestions'
import { searchEmojis } from '../utils/emojiWorkerClient'
import { mentionToken } from '../utils/mentions'
import { findCommandTrigger, toCommandCandidates } from '../utils/slashCommands'

const MAX_SUGGESTIONS = 8

/** Completes members, roles, channels, emojis and, where they can be used, commands while somebody types in a channel. Without one, only emojis that everybody has. */
export const useSuggestions = (channelId: () => string | undefined, withCommands: () => boolean = () => false) => {
  const chat = useChatStore()
  const messageText = useMessageTextStore()
  const expressions = useExpressionsStore()
  const slashCommands = useSlashCommandStore()
  const trigger = ref<SuggestionTrigger | null>(null)
  const emojis = ref<SuggestionCandidate[]>([])
  const activeIndex = ref(0)
  /** Where a suggestion was picked or refused. It stays quiet there. */
  let quietAt = -1

  const mayMentionAll = computed(() => chat.canInChannel(channelId() ?? '', 'mention_everyone'))
  const people = computed((): SuggestionCandidate[] => {
    const labelOf = (kind: 'user' | 'role', id: string) => messageText.directory.labels.get(mentionToken(kind, id))
    return [
      ...messageText.members.map((user) => ({
        key: user.id, name: user.username, insert: labelOf('user', user.id) ?? '', detail: labelOf('user', user.id)?.slice(user.username.trim().length + 1),
        kind: 'user' as const, avatarUrl: user.avatar_url, color: chat.getPrimaryServerRole(user)?.color, online: chat.getUserPresenceStatus(user) !== 'invisible'
      })),
      ...messageText.mentionableRoles.filter((role) => role.mentionable || mayMentionAll.value).map((role) => ({
        key: role.id, name: role.name, insert: labelOf('role', role.id) ?? '', detail: 'Role', kind: 'role' as const, color: role.color
      })),
      ...(mayMentionAll.value ? [
        { key: 'everyone', name: 'everyone', insert: '@everyone', detail: 'Notify all members of this channel', kind: 'everyone' as const },
        { key: 'here', name: 'here', insert: '@here', detail: 'Notify all members who are connected', kind: 'everyone' as const }
      ] : [])
    ].filter(({ insert }) => insert)
  })
  const channels = computed((): SuggestionCandidate[] => chat.channels.flatMap((channel) => {
    const insert = messageText.directory.labels.get(mentionToken('channel', channel.id))
    const detail = channel.parent_id
      ? `Thread in ${chat.channels.find(({ id }) => id === channel.parent_id)?.name}`
      : chat.activeServerCategories.find(({ id }) => id === channel.category_id)?.name
    return insert ? [{ key: channel.id, name: channel.name, insert, detail, kind: 'channel' as const }] : []
  }))

  const customEmojis = computed((): SuggestionCandidate[] => expressions.emojis.map(({ id, name, url }) =>
    ({ key: id, name, insert: `:${name}:`, detail: 'This server', imageUrl: url, kind: 'emoji' })))
  const commands = computed(() => toCommandCandidates(slashCommands.commandsOf(channelId() ?? ''),
    (id) => chat.users.find((user) => user.id === id)?.username ?? 'Bot',
    (command) => { slashCommands.draft = { channelId: channelId() ?? '', command } }))

  const suggestions = computed((): SuggestionCandidate[] => {
    if (!trigger.value) return []
    const { sign, query } = trigger.value
    if (sign === ':') {
      const custom = !channelId() ? [] : rankSuggestions(customEmojis.value, query, MAX_SUGGESTIONS).map((entry) => ({ ...entry, name: entry.insert }))
      return [...custom, ...emojis.value].slice(0, MAX_SUGGESTIONS)
    }
    return !channelId() ? [] : rankSuggestions(sign === '@' ? people.value : sign === '/' ? commands.value : channels.value, query, MAX_SUGGESTIONS)
  })
  watch(() => suggestions.value.map(({ key }) => key).join(' '), () => { activeIndex.value = 0 })

  const loadEmojis = async (wanted: SuggestionTrigger) => {
    const found = await searchEmojis(wanted.query, MAX_SUGGESTIONS).catch(() => [])
    // Typing went on meanwhile.
    if (trigger.value?.sign !== ':' || trigger.value.query !== wanted.query) return
    emojis.value = found.map(({ emoji, names }) => ({ key: emoji, name: `:${names[0]}:`, insert: emoji, kind: 'emoji' }))
  }

  /** Has to be called whenever the text or the cursor changes. */
  const update = (text: string, cursor: number | null) => {
    const next = cursor === null ? null : (withCommands() ? findCommandTrigger(text, cursor) : null) ?? findSuggestionTrigger(text, cursor)
    if (next?.start !== quietAt) quietAt = -1
    const wasCommand = trigger.value?.sign === '/'
    trigger.value = next && next.start !== quietAt ? next : null
    if (trigger.value?.sign === '/' && !wasCommand) slashCommands.load(channelId() ?? '')
    if (trigger.value?.sign === ':') void loadEmojis(trigger.value)
    else emojis.value = []
  }
  const hide = () => { trigger.value = null }
  /** Until something else is completed. */
  const dismiss = () => {
    quietAt = trigger.value?.start ?? -1
    hide()
  }
  const move = (step: number) => {
    const { length } = suggestions.value
    activeIndex.value = (activeIndex.value + step + length) % length
  }

  return { trigger, suggestions, activeIndex, update, hide, dismiss, move }
}
