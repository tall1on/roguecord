import { defineStore } from 'pinia'
import { reactive } from 'vue'
import { useChatStore } from './chat'
import { useEventNoticesStore } from './eventNotices'
import { useNotificationsStore } from './notifications'

type WatchState = { unread: boolean; mentions: number }
type WatchMessage = { id: string; channel_id: string; channel: string; author: string; text: string; mention: boolean }
/** What a server says about itself while it is not open. The connection of the private inbox brings it. */
export type WatchEvent = { url: string; type: string; payload: any }

const MAX_NAME = 100
const toText = (value: unknown, length: number) => typeof value === 'string' ? value.slice(0, length) : ''

/** Unread messages and mentions on the servers in the list that are not open. */
export const useOtherServersStore = defineStore('otherServers', () => {
  const chat = useChatStore()
  /** By the address of the server, the way browsers write it. */
  const states = reactive(new Map<string, WatchState>())
  /** The names and icons that were taken over last. */
  const looks = new Map<string, string>()

  const urlOf = (address: string) => {
    try { return new URL(address).href } catch { return address }
  }
  const get = (connectionId: string) => {
    const address = chat.savedConnections.find(({ id }) => id === connectionId)?.address
    return address ? states.get(urlOf(address)) : undefined
  }

  const receive = ({ url, type, payload }: WatchEvent) => {
    if (type === 'gone') return void states.delete(url)
    const connection = chat.savedConnections.find(({ address }) => urlOf(address) === url)
    if (!connection || !payload) return
    if (type === 'state') {
      states.set(url, { unread: payload.unread === true, mentions: Math.max(0, Number(payload.mentions) || 0) })
      const look = JSON.stringify(payload.server)
      if (connection.id === chat.activeConnectionId || !payload.server || looks.get(url) === look) return
      looks.set(url, look)
      chat.applyServerLook(connection.id, payload.server)
    } else if (type === 'event' && connection.id !== chat.activeConnectionId && ['start', 'reminder', 'cancelled'].includes(payload.kind)) {
      useEventNoticesStore().show({
        kind: payload.kind, id: toText(payload.id, MAX_NAME), name: toText(payload.name, MAX_NAME), starts_at: Number(payload.starts_at) || 0,
        channel_id: toText(payload.channel_id, MAX_NAME) || null
      }, connection.address, connection.name)
    } else if (type === 'message' && connection.id !== chat.activeConnectionId) {
      const message = payload as WatchMessage
      useNotificationsStore().notifyElsewhere(connection.address, connection.name, {
        channel_id: toText(message.channel_id, MAX_NAME), channel: toText(message.channel, MAX_NAME), author: toText(message.author, MAX_NAME), text: toText(message.text, 300)
      })
    }
  }

  return { get, receive }
})
