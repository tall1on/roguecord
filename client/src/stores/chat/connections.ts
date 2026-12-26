import { ref, type Ref } from 'vue';
import { forgetServerAddress } from '../../utils/knownServers';
import { cacheServerIcon, getCachedServerIcon, removeCachedServerIcon } from '../../utils/serverIconCache';
import { parseServerInput } from '../../utils/inviteLink';
import { readTagLook } from '../../utils/serverTags';
import { normalizeServerAddress } from '../../utils/wsMessageCore';
import type { SavedConnection, Server } from './types';

type ConnectionsContext = {
  server: Ref<Server | null>;
  lastError: Ref<string | null>;
  connect: (address: string) => void;
  disconnect: () => void;
  useInvite: (address: string, code: string) => void;
  leaveInbox: (address: string) => void;
  resolveConnectedServerBaseUrl: (wsAddress?: string | null) => string;
};

/** The list of servers on the left, with their names and icons. */
export const useSavedConnections = ({ server, lastError, connect, disconnect, useInvite, leaveInbox, resolveConnectedServerBaseUrl }: ConnectionsContext) => {
  const DEFAULT_NEW_USER_SERVER_ADDRESS = 'wss://rc1.exatek.de:1337';

  const seedDefaultSavedConnections = (): SavedConnection[] => {
    const defaultAddress = DEFAULT_NEW_USER_SERVER_ADDRESS.trim();
    const normalizedDefaultAddress = defaultAddress.replace(/(ws:\/\/|wss:\/\/)?0\.0\.0\.0(?=[:/]|$)/i, (_match, protocol) => `${protocol || ''}localhost`);

    return [
      {
        id: crypto.randomUUID(),
        name: 'rc1.exatek.de',
        address: normalizedDefaultAddress,
        cachedIconUrl: null
      }
    ];
  };

  const readSavedConnections = (): SavedConnection[] => {
    const rawStoredConnections = JSON.parse(localStorage.getItem('savedConnections') || '[]');
    const normalizedConnections = (Array.isArray(rawStoredConnections) ? rawStoredConnections : []).map((c: SavedConnection) => ({
      ...c,
      address: c.address.replace(/(ws:\/\/|wss:\/\/)?0\.0\.0\.0/, (_match, p1) => `${p1 || ''}localhost`),
      cachedIconUrl: c.cachedIconUrl || getCachedServerIcon(c.id)?.dataUrl || null
    }));

    if (normalizedConnections.length > 0) {
      return normalizedConnections;
    }

    const defaultConnections = seedDefaultSavedConnections();
    localStorage.setItem('savedConnections', JSON.stringify(defaultConnections));
    return defaultConnections;
  };

  const savedConnections = ref<SavedConnection[]>(readSavedConnections());
  const activeConnectionId = ref<string | null>(null);

  const getActiveConnectionAddress = (): string | null => {
    if (!activeConnectionId.value) {
      return null;
    }

    return savedConnections.value.find((connection) => connection.id === activeConnectionId.value)?.address || null;
  };

  const appendServerIconVersion = (url: string, version?: string | null) => {
    const normalizedVersion = (version || '').trim();
    if (!normalizedVersion) {
      return url;
    }

    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}v=${encodeURIComponent(normalizedVersion)}`;
  };

  const resolveServerIconUrl = (iconPath?: string | null, wsAddress?: string | null, version?: string | null) => {
    const path = (iconPath || '').trim();
    if (!path) {
      return null;
    }

    if (path.startsWith('s3:')) {
      const key = path.slice(3).trim();
      if (!key) {
        return null;
      }

      return appendServerIconVersion(`${resolveConnectedServerBaseUrl(wsAddress)}/server-icons/s3/${encodeURIComponent(key)}`, version);
    }

    if (/^(data:|blob:|https?:\/\/|\/\/)/i.test(path)) {
      return path;
    }

    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return appendServerIconVersion(`${resolveConnectedServerBaseUrl(wsAddress)}${normalizedPath}`, version);
  };

  const getConnectionNameFromAddress = (address: string) => {
    try {
      const normalizedForParsing = address.startsWith('ws://') || address.startsWith('wss://')
        ? address
        : `ws://${address}`;
      const url = new URL(normalizedForParsing);
      return url.hostname || address;
    } catch {
      return address;
    }
  };

  const addSavedConnection = (address: string, name?: string) => {
    // Replace 0.0.0.0 with localhost to prevent browser connection errors
    address = normalizeServerAddress(address);

    const existing = savedConnections.value.find((c) => c.address === address);
    if (existing) {
      return existing;
    }

    const newConnection: SavedConnection = {
      id: crypto.randomUUID(),
      name: (name || getConnectionNameFromAddress(address)).trim() || 'Server',
      address,
      cachedIconUrl: null
    };
    savedConnections.value.push(newConnection);
    localStorage.setItem('savedConnections', JSON.stringify(savedConnections.value));
    return newConnection;
  };

  const validateServerConnection = (address: string) => {
    return new Promise<void>((resolve, reject) => {
      const wsUrl = normalizeServerAddress(address);
      if (!wsUrl) {
        reject(new Error('WebSocket address is required'));
        return;
      }

      let settled = false;
      const testSocket = new WebSocket(wsUrl);
      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        testSocket.close();
        reject(new Error('Connection timed out'));
      }, 5000);

      testSocket.onopen = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        testSocket.close();
        resolve();
      };

      testSocket.onerror = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        reject(new Error('Failed to connect to server'));
      };

      testSocket.onclose = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        reject(new Error('Failed to connect to server'));
      };
    });
  };

  /** Takes an address or an invite link. */
  const addServerConnection = async (input: string) => {
    lastError.value = null;
    const { address, code } = parseServerInput(input);
    const wsUrl = normalizeServerAddress(address);
    if (!wsUrl) {
      lastError.value = 'WebSocket address is required';
      return false;
    }

    try {
      await validateServerConnection(wsUrl);
      const connection = addSavedConnection(wsUrl);
      if (code) useInvite(connection.address, code);
      connect(connection.address);
      return true;
    } catch (error) {
      lastError.value = error instanceof Error ? error.message : 'Failed to connect to server';
      return false;
    }
  };

  const removeSavedConnection = (id: string) => {
    const removed = savedConnections.value.find(c => c.id === id);
    if (removed) {
      leaveInbox(removed.address);
      forgetServerAddress(removed.address);
    }
    savedConnections.value = savedConnections.value.filter(c => c.id !== id);
    localStorage.setItem('savedConnections', JSON.stringify(savedConnections.value));
    
    if (activeConnectionId.value === id) {
      disconnect();
      localStorage.removeItem('lastUsedServer');
    }
  };

  /** Takes over the name and icon of a server in the list, which does not have to be the open one. */
  const applyServerLook = (connectionId: string, nextServer: Pick<Server, 'id' | 'title' | 'iconPath' | 'updatedAt' | 'tag'>) => {
    const currentConnection = savedConnections.value.find((c) => c.id === connectionId);
    if (!currentConnection) return;
    const nextTitle = (nextServer.title || '').trim();
    const resolvedIconUrl = resolveServerIconUrl(nextServer.iconPath || null, currentConnection.address, nextServer.updatedAt || null);
    const cachedEntry = getCachedServerIcon(currentConnection.id);
    let hasChanges = false;

    if (nextTitle && currentConnection.name !== nextTitle) {
      currentConnection.name = nextTitle;
      hasChanges = true;
    }

    if ((currentConnection.iconUrl || null) !== resolvedIconUrl) {
      currentConnection.iconUrl = resolvedIconUrl;
      hasChanges = true;
    }

    const nextTag = readTagLook(nextServer.tag);
    if (currentConnection.serverId !== nextServer.id || JSON.stringify(currentConnection.tag ?? null) !== JSON.stringify(nextTag)) {
      currentConnection.serverId = nextServer.id;
      currentConnection.tag = nextTag;
      hasChanges = true;
    }

    const nextCachedIconUrl = cachedEntry?.dataUrl || currentConnection.cachedIconUrl || null;
    if ((currentConnection.cachedIconUrl || null) !== nextCachedIconUrl) {
      currentConnection.cachedIconUrl = nextCachedIconUrl;
      hasChanges = true;
    }

    if (resolvedIconUrl) {
      void cacheServerIcon(currentConnection.id, resolvedIconUrl).then((entry) => {
        if (!entry) {
          return;
        }

        const refreshedConnection = savedConnections.value.find((c) => c.id === currentConnection.id);
        if (!refreshedConnection) {
          return;
        }

        if (refreshedConnection.cachedIconUrl !== entry.dataUrl) {
          refreshedConnection.cachedIconUrl = entry.dataUrl;
          localStorage.setItem('savedConnections', JSON.stringify(savedConnections.value));
        }
      });
    } else if (currentConnection.cachedIconUrl || cachedEntry) {
      currentConnection.cachedIconUrl = null;
      removeCachedServerIcon(currentConnection.id);
      hasChanges = true;
    }

    if (hasChanges) {
      localStorage.setItem('savedConnections', JSON.stringify(savedConnections.value));
    }
  };

  const applyServerState = (nextServer: Server) => {
    server.value = nextServer;
    if (activeConnectionId.value) applyServerLook(activeConnectionId.value, nextServer);
  };

  const removeCurrentServerAndFallback = () => {
    const removedConnectionId = activeConnectionId.value;
    if (!removedConnectionId) {
      disconnect();
      return;
    }

    const currentConnection = savedConnections.value.find((c) => c.id === removedConnectionId);
    if (currentConnection) {
      leaveInbox(currentConnection.address);
      forgetServerAddress(currentConnection.address);
    }
    removeCachedServerIcon(removedConnectionId);
    savedConnections.value = savedConnections.value.filter((c) => c.id !== removedConnectionId);
    localStorage.setItem('savedConnections', JSON.stringify(savedConnections.value));

    const lastUsedServer = localStorage.getItem('lastUsedServer');
    if (currentConnection && lastUsedServer === currentConnection.address) {
      const fallbackConnection = savedConnections.value[0];
      if (fallbackConnection) {
        localStorage.setItem('lastUsedServer', fallbackConnection.address);
      } else {
        localStorage.removeItem('lastUsedServer');
      }
    }

    const fallbackConnection = savedConnections.value[0];
    disconnect();

    if (fallbackConnection) {
      connect(fallbackConnection.address);
    }
  };

  return {
    savedConnections,
    activeConnectionId,
    getActiveConnectionAddress,
    resolveServerIconUrl,
    addSavedConnection,
    addServerConnection,
    removeSavedConnection,
    applyServerLook,
    applyServerState,
    removeCurrentServerAndFallback
  };
};
