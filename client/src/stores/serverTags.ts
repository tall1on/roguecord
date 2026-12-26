import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { readWornTag, type WornTag } from '../utils/serverTags'
import { useChatStore } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'

const STORAGE_KEY = 'roguecord.worn-tag.v1'

/** Members show off a server by wearing its tag. Which one they chose is saved on the device, and told to every server they open. */
export const useServerTagsStore = defineStore('serverTags', () => {
  const chat = useChatStore()
  /** By member of the open server. */
  const tags = shallowRef<ReadonlyMap<string, WornTag>>(new Map())
  /** Older servers have no tags. */
  const supported = ref(false)
  const showsForeign = ref(true)
  /** Why the open server does not show the chosen tag. */
  const problem = ref('')
  /** The id of a saved server, or nothing for no tag. Null if this device never chose, so that it does not undo what another one did. */
  const chosen = ref(localStorage.getItem(STORAGE_KEY))

  /** The servers in the list that have a tag. */
  const available = computed(() => chat.savedConnections.filter(({ tag, serverId }) => tag && serverId))
  const get = (userId: string | null | undefined): WornTag | undefined => userId ? tags.value.get(userId) : undefined
  const own = computed(() => get(chat.currentUser?.id))
  const selected = computed(() => available.value.find(({ id, serverId }) => chosen.value === null ? serverId === own.value?.serverId : id === chosen.value)?.id ?? '')

  const wish = computed(() => {
    const connection = available.value.find(({ id }) => id === chosen.value)
    return JSON.stringify(connection ? { ...connection.tag, server_id: connection.serverId, address: connection.address } : null)
  })
  const tell = () => {
    if (supported.value && chosen.value !== null) chat.send('wear_server_tag', { tag: JSON.parse(wish.value) })
  }
  watch(wish, tell)
  const wear = (connectionId: string) => {
    chosen.value = connectionId
    localStorage.setItem(STORAGE_KEY, connectionId)
    problem.value = ''
    // Choosing none for the first time changes nothing here, but maybe on the server.
    if (!connectionId) tell()
  }

  let isNew = false
  onServerEvent('authenticated', () => {
    isNew = true
    chat.send('get_server_tags')
  })
  onServerEvent('server_tags', (payload) => {
    tags.value = new Map((Array.isArray(payload.tags) ? payload.tags : []).flatMap((entry: any) => {
      const tag = readWornTag(entry)
      return tag ? [[String(entry.user_id), tag] as const] : []
    }))
    showsForeign.value = payload.shows_foreign !== false
    supported.value = true
    if (isNew) tell()
    isNew = false
  })
  onServerEvent('server_tag_changed', ({ user_id, tag }) => {
    const next = new Map(tags.value)
    const worn = readWornTag(tag)
    if (worn) next.set(String(user_id), worn)
    else next.delete(String(user_id))
    tags.value = next
  })
  onServerEvent('server_tag_worn', (payload) => { problem.value = typeof payload.problem === 'string' ? payload.problem : '' })
  onServerReset(() => {
    tags.value = new Map()
    supported.value = false
    showsForeign.value = true
    problem.value = ''
  })

  return { supported, showsForeign, problem, available, selected, own, get, wear }
})
