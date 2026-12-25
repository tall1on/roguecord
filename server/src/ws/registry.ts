import type { ClientConnection } from './connectionManager';

/** Answers one message type. The payload comes from the network, so every handler checks it. */
export type Handler = (client: ClientConnection, payload: any, type: string) => unknown;
export type HandlerMap = Record<string, Handler>;

/** Joins the maps of all features and refuses two features that claim the same message type. */
export function createRegistry(...features: HandlerMap[]): Map<string, Handler> {
  const registry = new Map<string, Handler>();
  for (const feature of features) {
    for (const [type, handler] of Object.entries(feature)) {
      if (registry.has(type)) throw new Error(`Message type registered twice: ${type}`);
      registry.set(type, handler);
    }
  }
  return registry;
}
