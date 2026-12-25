import { shallowReactive, type Component } from 'vue'
import type { Channel, Message } from '../stores/chat'

/** Something a feature shows in a message under its text, such as a poll. The component gets the message as `message`. */
type MessageBlock = {
  id: string
  order: number
  shows: (message: Message) => boolean
  component: Component
  /** Whether it says everything that is in the text, so that the text does not have to be shown as well. */
  replacesText?: (message: Message) => boolean
}
/** A button in the header of a text channel. The component gets the channel as `channel`. */
type HeaderAction = { id: string; order: number; shows?: (channel: Channel) => boolean; component: Component }

const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order
const register = <T extends { id: string; order: number }>(list: T[], entry: T) => {
  const next = [...list.filter(({ id }) => id !== entry.id), entry].sort(byOrder)
  list.splice(0, list.length, ...next)
}

const blocks = shallowReactive<MessageBlock[]>([])
const headerActions = shallowReactive<HeaderAction[]>([])

/** Call these once, from the `start` function of a feature. */
export const addMessageBlock = (block: MessageBlock) => register(blocks, block)
export const addHeaderAction = (action: HeaderAction) => register(headerActions, action)

export const getMessageBlocks = (message: Message) => blocks.filter(({ shows }) => shows(message))
export const getHeaderActions = (channel: Channel) => headerActions.filter(({ shows }) => shows?.(channel) ?? true)
