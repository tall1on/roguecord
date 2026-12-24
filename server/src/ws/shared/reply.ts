import type { ClientConnection } from '../connectionManager';

export const reply = (client: ClientConnection, type: string, payload: object) => client.ws.send(JSON.stringify({ type, payload }));
export const replyError = (client: ClientConnection, message: string) => reply(client, 'error', { message });
