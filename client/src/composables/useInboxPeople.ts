import { computed } from 'vue'
import { useChatStore } from '../stores/chat'
import type { Letter } from '../utils/inboxTypes'

/** Who is who in private messages. */
export const useInboxPeople = () => {
  const chat = useChatStore()
  const { inbox } = chat
  const me = computed(() => chat.identityInfo?.fingerprint || '')
  const names = computed(() => new Map(inbox.contacts.map(({ id, name }) => [id, name])))
  const nameOf = (id: string, letter?: Letter) => id === me.value ? 'You' : names.value.get(id) || letter?.names[id] || id.slice(0, 10)
  const titleOf = (members: string[], letter?: Letter) => members.filter((id) => id !== me.value).map((id) => nameOf(id, letter)).join(', ')
  /** Names come from servers, so they can be wrong or taken by somebody else. */
  const cautionAbout = (id: string) => {
    const contact = inbox.contacts.find((entry) => entry.id === id)
    if (!contact) return ''
    return [
      ...contact.others.map((other) => `Called “${other.name}” on ${other.server}.`),
      ...(inbox.contacts.some((entry) => entry.id !== id && entry.name === contact.name) ? ['Somebody else has the same name. Compare the safety number.'] : [])
    ].join(' ')
  }
  return { me, inbox, names, nameOf, titleOf, cautionAbout }
}
