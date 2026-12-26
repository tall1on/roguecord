import { defineStore } from 'pinia'
import { computed, shallowRef, watch } from 'vue'
import { notify } from '../ui/notices'
import type { ServerPermission } from '../utils/serverPermissions'
import { useChatStore } from './chat'
import { createCallLink, type CallLink } from './chat/callLink'
import { createCallLists } from './chat/callLists'
import { callPark } from './chat/callPark'
import { emitCallEvent } from './serverEvents'

type Listener = (message: any) => void

/**
 * The server of the current call. Usually that is the open one. When the member opens another server during a call,
 * the call keeps its old connection until it ends. Everything about the own call has to ask here and not the chat
 * store, which always belongs to the open server.
 */
export const useCallHostStore = defineStore('callHost', () => {
  const chat = useChatStore()
  const link = shallowRef<CallLink | null>(null)
  const listeners = new Set<Listener>()
  let call = { isActive: () => false, end: () => {} }

  /** Calls on the open server. */
  const viewedLists = createCallLists(() => chat.users)
  const hear = (message: any) => { for (const listener of [...listeners]) listener(message) }
  chat.addMessageListener((message) => {
    viewedLists.handle(message)
    if (!link.value) hear(message)
  })
  watch(() => chat.isConnected, (isConnected) => { if (!isConnected) viewedLists.clear() }, { flush: 'sync' })

  const isParked = computed(() => link.value !== null)
  const connectionId = computed(() => link.value ? link.value.connection.id : chat.activeConnectionId)
  /** Whether the call is on the server that is open. */
  const isViewed = computed(() => connectionId.value === chat.activeConnectionId)
  const serverName = computed(() => chat.savedConnections.find(({ id }) => id === connectionId.value)?.name ?? link.value?.connection.name ?? '')
  const address = computed(() => chat.savedConnections.find(({ id }) => id === connectionId.value)?.address ?? link.value?.connection.address ?? null)
  const isConnected = computed(() => link.value ? link.value.isConnected.value : chat.isConnected)
  /** Leaving the server on purpose ends the call, a lost connection does not. */
  const lastDisconnectWasIntentional = computed(() => !link.value && chat.lastDisconnectWasIntentional)
  const currentUser = computed(() => link.value ? link.value.currentUser.value : chat.currentUser)
  const users = computed(() => link.value ? link.value.users.value : chat.users)
  const channels = computed(() => link.value ? link.value.channels.value : chat.channels)
  const lists = computed(() => link.value ? link.value.lists : viewedLists)

  const canInChannel = (channelId: string | null | undefined, permission: ServerPermission) =>
    (link.value ?? chat).canInChannel(channelId, permission)
  const send = (type: string, payload: any = {}): boolean => (link.value ?? chat).send(type, payload)

  /** The call store says here whether a call goes on, and how to end it. */
  const connectCall = (handlers: typeof call) => { call = handlers }

  /** Gives up a connection that was only kept for the call. */
  const release = () => {
    const current = link.value
    if (!current) return
    link.value = null
    current.close()
  }
  const endCall = (reason?: string) => {
    const name = serverName.value
    call.end()
    release()
    if (reason) notify(`The call on ${name} ended. ${reason}`)
  }

  callPark.isParked = () => link.value !== null
  callPark.wants = () => !link.value && call.isActive()
  callPark.keep = (parked) => {
    const current = createCallLink(parked, {
      lists: viewedLists,
      onMessage: hear,
      onHandled: emitCallEvent,
      onLost: () => notify(`The connection to ${parked.connection.name} was lost. Trying to get back into the call.`),
      onEnd: (reason) => { if (link.value === current) endCall(reason) }
    })
    link.value = current
    current.start()
  }

  // Without the server or with another identity, nobody could see or leave the call anymore.
  watch(() => !!link.value && !chat.savedConnections.some(({ id }) => id === link.value!.connection.id), (gone) => { if (gone) endCall() })
  watch(() => chat.identityInfo?.fingerprint, (_, before) => { if (before && link.value) endCall() })

  return {
    isParked, isViewed, connectionId, serverName, address, isConnected, lastDisconnectWasIntentional, currentUser, users, channels,
    channelParticipants: viewedLists.participants,
    callStartedAt: viewedLists.startedAt,
    /** Of the server of the call, which can be another one than the open one. */
    hostParticipants: computed(() => lists.value.participants.value),
    getCallStartedAt: (channelId: string): number | null =>
      viewedLists.startedAt.value.get(channelId) ?? lists.value.startedAt.value.get(channelId) ?? null,
    canInChannel, send, connectCall, release,
    addMessageListener: (listener: Listener) => { listeners.add(listener) },
    removeMessageListener: (listener: Listener) => { listeners.delete(listener) }
  }
})
