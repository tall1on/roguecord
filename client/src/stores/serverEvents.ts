/**
 * How features hear from the server without being part of the chat store. Handlers run right after the chat store
 * took over the message, so its state is already current.
 */
type EventHandler = (payload: any, type: string) => void

const eventHandlers = new Map<string, Set<EventHandler>>()
const resetHandlers = new Set<() => void>()

/** Calls `handler` for messages of these types. Returns a function that stops it. */
export const onServerEvent = (types: string | string[], handler: EventHandler) => {
  const wanted = Array.isArray(types) ? types : [types]
  for (const type of wanted) {
    if (!eventHandlers.has(type)) eventHandlers.set(type, new Set())
    eventHandlers.get(type)!.add(handler)
  }
  return () => { for (const type of wanted) eventHandlers.get(type)?.delete(handler) }
}

/** Calls `handler` when the app leaves a server, to forget what belongs to it. Not when a lost connection comes back. */
export const onServerReset = (handler: () => void) => {
  resetHandlers.add(handler)
  return () => { resetHandlers.delete(handler) }
}

const run = (handler: () => void) => {
  try {
    handler()
  } catch (error) {
    // One feature must not stop the others.
    console.error('A feature could not handle a server event:', error)
  }
}

export const emitServerEvent = (message: { type?: unknown; payload?: unknown }) => {
  const type = String(message.type)
  for (const handler of [...eventHandlers.get(type) ?? []]) run(() => handler(message.payload ?? {}, type))
}

export const emitServerReset = () => {
  for (const handler of [...resetHandlers]) run(handler)
}
