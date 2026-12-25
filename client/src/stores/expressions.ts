import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { changeExpressions, type Expression, type ExpressionKind } from '../utils/expressions'
import { getHttpBaseFromWsAddress } from '../utils/wsMessageCore'
import { useCallHostStore } from './callHost'
import { useChatStore } from './chat'
import { onCallEvent, onServerEvent } from './serverEvents'

const EVENTS = ['expressions_list', 'expression_updated', 'expression_deleted']
const NONE: readonly Expression[] = []

/**
 * Custom emoji, stickers and sounds. Lists are kept by connection: coming back to a server shows its emoji at once, and
 * the call can be on another server than the open one.
 */
export const useExpressionsStore = defineStore('expressions', () => {
  const chat = useChatStore()
  const host = useCallHostStore()
  /** Servers without a list do not know expressions, or did not answer yet. */
  const lists = shallowRef<ReadonlyMap<string, readonly Expression[]>>(new Map())

  const change = (connectionId: string | null, address: string | null | undefined, type: string, payload: any) => {
    const current = connectionId ? lists.value.get(connectionId) : undefined
    // A change says nothing about the rest, and the list is on its way.
    if (!connectionId || !address || (!current && type !== 'expressions_list')) return
    const base = getHttpBaseFromWsAddress(address, window.location.origin)
    lists.value = new Map(lists.value).set(connectionId, changeExpressions(current ?? NONE, type, payload, base))
  }

  onServerEvent('authenticated', () => { chat.send('get_expressions') })
  onServerEvent(EVENTS, (payload, type) => {
    const connection = chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)
    change(chat.activeConnectionId, connection?.address, type, payload)
  })
  onCallEvent('authenticated', () => { if (host.isParked) host.send('get_expressions') })
  onCallEvent(EVENTS, (payload, type) => { if (host.isParked) change(host.connectionId, host.address, type, payload) })

  const all = computed(() => lists.value.get(chat.activeConnectionId ?? '') ?? NONE)
  /** Whether the open server knows expressions. */
  const isSupported = computed(() => lists.value.has(chat.activeConnectionId ?? ''))
  const ofKind = (kind: ExpressionKind) => all.value.filter((entry) => entry.kind === kind)
  const emojis = computed(() => ofKind('emoji'))
  const stickers = computed(() => ofKind('sticker'))
  const sounds = computed(() => ofKind('sound'))
  const byId = computed(() => new Map(all.value.map((entry) => [entry.id, entry])))
  const get = (kind: ExpressionKind, id: string): Expression | undefined => {
    const entry = byId.value.get(id)
    return entry?.kind === kind ? entry : undefined
  }
  const emojisByName = computed(() => new Map(emojis.value.map((entry) => [entry.name.toLowerCase(), entry])))
  const callSounds = computed(() => (lists.value.get(host.connectionId ?? '') ?? NONE).filter(({ kind }) => kind === 'sound'))

  const mayManage = computed(() => isSupported.value && chat.currentUserHasPermission('manage_expressions'))
  /** Own ones, and those of lower or former members. */
  const mayChange = (entry: Expression) => {
    if (!mayManage.value) return false
    const creator = chat.users.find(({ id }) => id === entry.creatorId)
    return chat.currentUserIsAdmin || !creator || creator.id === chat.currentUser?.id || chat.canManageTargetUser(creator, 'manage_expressions')
  }

  const create = (values: { kind: ExpressionKind; name: string; emoji?: string | null; data_base64: string }) => {
    const request_id = crypto.randomUUID()
    return chat.request('create_expression', { ...values, request_id }, ({ type, payload }) =>
      type === 'expression_saved' && payload.request_id === request_id ? true : null, 60_000)
  }
  const update = (id: string, values: { name?: string; emoji?: string | null; volume?: number }) =>
    chat.request('update_expression', { id, ...values }, ({ type, payload }) => type === 'expression_saved' && payload.expression?.id === id ? true : null)
  const remove = (id: string) =>
    chat.request('delete_expression', { id }, ({ type, payload }) => type === 'expression_removed' && payload.id === id ? true : null)
  const sendSticker = (channelId: string, stickerId: string, replyToId: string | null) =>
    chat.request('send_sticker', { channel_id: channelId, sticker_id: stickerId, reply_to_message_id: replyToId }, ({ type, payload }) =>
      type === 'new_message' && payload.message?.user_id === chat.currentUser?.id && payload.message?.sticker?.id === stickerId ? true : null)

  return { all, isSupported, emojis, stickers, sounds, emojisByName, callSounds, mayManage, mayChange, get, create, update, remove, sendSticker }
})
