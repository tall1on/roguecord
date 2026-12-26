import type { ClientConnection } from '../connectionManager';

export const reply = (client: ClientConnection, type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
/** `more` tells clients what the error is about. */
export const replyError = (client: ClientConnection, message: string, more: object = {}) => reply(client, 'error', { message, ...more });
