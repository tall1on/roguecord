import { WebSocket } from 'ws';

export interface ClientConnection {
  ws: WebSocket;
  userId?: string;
  ipAddress?: string;
  /** Whose app this is, if it only watches the server in the background. Such a client has no `userId`. */
  watcherId?: string;
  authBusy?: boolean;
  /** Signed in with the token of a bot. */
  isBot?: boolean;
  isAlive: boolean;
  missedPongs?: number;
  identityVersion?: number;
  /** The join in progress. Leaving, or joining elsewhere, replaces it and so cancels it. */
  pendingVoiceJoin?: { channelId: string } | null;
  /** Identifies one running app, so that it can take over its own dropped connection. */
  voiceSessionId?: string;
  /** What this client was told about channels, categories and its permissions in them. */
  view?: { channels: Map<string, string>; categories: string; permissions: string };
  /** Whether this app knows threads and forums. Older ones never hear of them. */
  threads?: boolean;
  /** The roles whose view of the server this client looks at, and what it was last told about it. */
  rolePreview?: { roleIds: string[]; sent: string };
}

class ConnectionManager {
  private clients: Set<ClientConnection> = new Set();

  addClient(ws: WebSocket, ipAddress?: string): ClientConnection {
    const client: ClientConnection = { ws, isAlive: true, ipAddress };
    this.clients.add(client);
    return client;
  }

  removeClient(client: ClientConnection) {
    this.clients.delete(client);
  }

  getClients(): Set<ClientConnection> {
    return this.clients;
  }

  setUserId(client: ClientConnection, userId: string) {
    client.identityVersion = (client.identityVersion || 0) + 1;
    client.userId = userId;
  }

  /** Everybody whose app runs, whether they have this server open or another one. */
  getOnlineUserIds(): string[] {
    const ids = new Set<string>();
    for (const client of this.clients) {
      const id = client.userId ?? client.watcherId;
      if (id) ids.add(id);
    }
    return Array.from(ids);
  }

  isUserOnline(userId: string, excludeClient?: ClientConnection): boolean {
    for (const client of this.clients) {
      if (client !== excludeClient && (client.userId === userId || client.watcherId === userId)) {
        return true;
      }
    }
    return false;
  }

  /** Whether they have this server open. */
  isUserConnected(userId: string): boolean {
    for (const client of this.clients) if (client.userId === userId) return true;
    return false;
  }

  broadcast(message: any) {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  broadcastToAuthenticated(message: any) {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.userId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  sendToUser(userId: string, message: any) {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.userId === userId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  getUserIp(userId: string): string | undefined {
    for (const client of this.clients) {
      if (client.userId === userId && client.ipAddress) {
        return client.ipAddress;
      }
    }
    return undefined;
  }

  closeUserConnections(userId: string): void {
    for (const client of this.clients) {
      if (client.userId === userId && client.ws.readyState === WebSocket.OPEN) {
        client.ws.close(4003, 'Moderation action enforced');
      }
    }
  }
}

export const connectionManager = new ConnectionManager();
