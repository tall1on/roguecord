/**
 * How features hear from the server without being part of the chat store. Handlers run right after the chat store
 * took over the message, so its state is already current.
 */
type EventHandler = (payload: any, type: string) => void

type Registry = Map<string, Set<EventHandler>>

const eventHandlers: Registry = new Map()
const callHandlers: Registry = new Map()
const resetHandlers = new Set<() => void>()

const listen = (registry: Registry, types: string | string[], handler: EventHandler) => {
  const wanted = Array.isArray(types) ? types : [types]
  for (const type of wanted) {
    if (!registry.has(type)) registry.set(type, new Set())
    registry.get(type)!.add(handler)
  }
  return () => { for (const type of wanted) registry.get(type)?.delete(handler) }
}

/** Calls `handler` for messages of these types from the open server. Returns a function that stops it. */
export const onServerEvent = (types: string | string[], handler: EventHandler) => listen(eventHandlers, types, handler)

/**
 * The same for messages from the server of the current call. That can be another one than the open server, see
 * `stores/callHost.ts`.
 */
export const onCallEvent = (types: string | string[], handler: EventHandler) => listen(callHandlers, types, handler)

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

type ServerMessage = { type?: unknown; payload?: unknown }

const emit = (registry: Registry, message: ServerMessage) => {
  const type = String(message.type)
  for (const handler of [...registry.get(type) ?? []]) run(() => handler(message.payload ?? {}, type))
}
export const emitServerEvent = (message: ServerMessage) => emit(eventHandlers, message)
export const emitCallEvent = (message: ServerMessage) => emit(callHandlers, message)

export const emitServerReset = () => {
  for (const handler of [...resetHandlers]) run(handler)
}
