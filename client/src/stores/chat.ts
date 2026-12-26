import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useIdentityVault } from '../utils/identityVault';
import { formatMoment } from '../utils/dateText';
import { hasMessages } from '../utils/channelRules';
import { rememberServer, unexpectedAddress } from '../utils/knownServers';
import { removeLegacyStoredAvatar } from '../utils/avatarStorage';
import {
  ALL_SERVER_PERMISSIONS,
  SERVER_PERMISSION_CATEGORY_LABELS,
  SERVER_PERMISSION_KEYS,
  SERVER_PERMISSION_METADATA
} from '../utils/serverPermissions';
import {
  DEFAULT_SERVER_PORT,
  normalizeIncomingMessage as normalizeIncomingMessageCore,
  normalizeIncomingMessages as normalizeIncomingMessagesCore,
  normalizeMessageReactions as normalizeMessageReactionsCore,
  normalizePresenceStatus,
  normalizeServerAddress,
  normalizeUser as normalizeUserCore,
  resolveConnectedServerBaseUrl as resolveConnectedServerBaseUrlCore,
  type WsMessageNormalizationContext
} from '../utils/wsMessageCore';
import { callPark } from './chat/callPark';
import { channelsAfter, sortChannels } from './chat/channelList';
import { useSavedConnections } from './chat/connections';
import { useFolders } from './chat/folders';
import { useJoining } from './chat/joining';
import { useMembers } from './chat/members';
import { useMessages } from './chat/messages';
import { useLocalProfile } from './chat/profile';
import { useRoles } from './chat/roles';
import { useServerAdmin } from './chat/serverAdmin';
import { useThreads } from './chat/threads';
import { createHeartbeat, createIncoming, reconnectDelay } from './chat/socket';
import { createSocketWait } from './chat/socketWait';
import type {
  ActiveMainPanel, Category, Channel, ChannelUnreadState, Message, MessageHandlers, MessageReaction, ModerationNotice, Server, User
} from './chat/types';
import { useUploads } from './chat/uploads';
import { useInbox } from './inbox';
import { emitCallEvent, emitServerEvent, emitServerReset } from './serverEvents';
import { useNotificationsStore } from './notifications';
import { useOtherServersStore } from './otherServers';

export type { ServerPermission } from '../utils/serverPermissions';
export type * from './chat/types';

/** The end and the reason of a kick or ban, as sentences. */
const describeRemoval = (payload: any) => [
  typeof payload?.expiresAt === 'number' ? ` It ends ${formatMoment(payload.expiresAt)}.` : '',
  payload?.reason ? ` Reason: ${payload.reason}` : ''
].join('');

export const useChatStore = defineStore('chat', () => {
  const ws = ref<WebSocket | null>(null);
  const isConnected = ref(false);
  const lastDisconnectWasIntentional = ref(false);
  const isConnecting = ref(false);
  const isAuthPending = ref(false);
  const isInitialSyncPending = ref(false);
  const hasReceivedInitialChannels = ref(false);
  const hasReceivedInitialMemberList = ref(false);
  const currentUser = ref<User | null>(null);
  const currentUserRole = ref<string>('user');
  const server = ref<Server | null>(null);
  const uncategorizedCategoryDeleted = ref(false);
  const lastError = ref<string | null>(null);
  const connectionError = ref<string | null>(null);
  const moderationNotice = ref<ModerationNotice | null>(null);
  const categories = ref<Category[]>([]);
  const serverChannels = ref<Channel[]>([]);
  /** With the threads that are known, which always come after the channels. */
  const channels = computed<Channel[]>({
    get: () => threadChannels.value.length ? [...serverChannels.value, ...threadChannels.value] : serverChannels.value,
    set: (next) => { serverChannels.value = next.filter(({ type }) => type !== 'thread'); }
  });
  let inboxOpen = false;
  const activeChannelId = ref<string | null>(null);
  const activeMainPanel = ref<ActiveMainPanel>({ type: 'text', channelId: null });

  const isSocketOpen = () => Boolean(ws.value && isConnected.value && ws.value.readyState === WebSocket.OPEN);

  const sendRaw = (raw: string): boolean => {
    const socket = ws.value;
    if (!socket || !isConnected.value || socket.readyState !== WebSocket.OPEN) {
      console.warn('Cannot send message, WebSocket not connected');
      return false;
    }
    try {
      socket.send(raw);
      return true;
    } catch {
      console.warn('Cannot send message, WebSocket not connected');
      return false;
    }
  };

  const send = (type: string, payload: any = {}): boolean => {
    return sendRaw(JSON.stringify({ type, payload }));
  };

  const messageListeners = ref<((message: any) => void)[]>([]);

  const addMessageListener = (listener: (message: any) => void) => {
    messageListeners.value.push(listener);
  };

  const removeMessageListener = (listener: (message: any) => void) => {
    messageListeners.value = messageListeners.value.filter(l => l !== listener);
  };

  // The other store needs this one, so it can only be asked for later.
  const playNewMessageNotificationSound = (message: Message) => useNotificationsStore().notifyMessage(message);

  const createWsMessageNormalizationContext = (): WsMessageNormalizationContext => ({
    currentUserId: currentUser.value?.id ?? null,
    activeConnectionId: activeConnectionId.value,
    savedConnections: savedConnections.value.map((connection) => ({
      id: connection.id,
      address: connection.address
    })),
    origin: window.location.origin
  });

  const normalizeUser = (user: any): User => normalizeUserCore(user, createWsMessageNormalizationContext());

  const normalizeUsers = (members: any[]): User[] => {
    const context = createWsMessageNormalizationContext();
    return members.map((member) => normalizeUserCore(member, context));
  };

  const resolveConnectedServerBaseUrl = (wsAddress?: string | null) =>
    resolveConnectedServerBaseUrlCore(wsAddress, createWsMessageNormalizationContext());

  const normalizeMessageReactions = (reactions: unknown): MessageReaction[] =>
    normalizeMessageReactionsCore(reactions, createWsMessageNormalizationContext());

  const normalizeIncomingMessage = (message: Message, wsAddress?: string | null): Message =>
    normalizeIncomingMessageCore(message, wsAddress, createWsMessageNormalizationContext());

  const normalizeIncomingMessages = (incomingMessages: Message[], wsAddress?: string | null): Message[] =>
    normalizeIncomingMessagesCore(incomingMessages, wsAddress, createWsMessageNormalizationContext());

  const updateInitialSyncPending = () => {
    isInitialSyncPending.value = Boolean(currentUser.value)
      && !(hasReceivedInitialChannels.value && hasReceivedInitialMemberList.value);
  };

  const { prepareAuthentication, inboxKeys, ...identity } = useIdentityVault();
  const inbox = useInbox(identity.identityInfo, inboxKeys, ws, (letter) => useNotificationsStore().notifyPrivateMessage(letter), (event) => useOtherServersStore().receive(event));
  const pendingAuth = new WeakMap<WebSocket, Awaited<ReturnType<typeof prepareAuthentication>>>();

  const {
    handlers: joinHandlers, setJoinCredentials, getJoinCredentials, finishJoining, closeJoinRequest, ...joining
  } = useJoining({
    isConnecting,
    isAuthPending,
    getAddress: () => connectedUrl,
    signIn: () => { if (isSocketOpen()) void authenticate(profile.localUsername.value ?? ''); },
    disconnect: () => disconnect()
  });
  const {
    activeConnectionId, savedConnections, getActiveConnectionAddress, applyServerState, removeCurrentServerAndFallback, ...connections
  } = useSavedConnections({
    server,
    lastError,
    connect: (address) => connect(address),
    disconnect: () => disconnect(),
    useInvite: (address, code) => setJoinCredentials(address, { code }),
    leaveInbox: (address) => inbox.leave(address),
    resolveConnectedServerBaseUrl
  });
  const {
    localAvatar, localDriverAvatar, initializeStoredAvatar, initializeStoredDriverAvatar, getAuthAvatarDataUrl, getAuthDriverAvatarDataUrl, ...profile
  } = useLocalProfile({ ws, isConnected, currentUser, send });
  const { handlers: roleHandlers, applyChannelPermissions, setPermissionsVersion, resetRoles, exportState: exportRoles, importState: _importRoles, ...roles } = useRoles({ server, currentUser });
  const { handlers: memberHandlers, ...members } = useMembers({
    currentUser,
    currentUserRole,
    send,
    normalizeUser,
    normalizeUsers,
    saveLocalStatusEmoji: profile.saveLocalStatusEmoji,
    saveLocalStatusText: profile.saveLocalStatusText,
    onMemberList: () => {
      hasReceivedInitialMemberList.value = true;
      updateInitialSyncPending();
    }
  });
  const socketWait = createSocketWait({ ws, send, addMessageListener, removeMessageListener });
  const {
    handlers: threadHandlers, threadChannels, forgetThreadsOf, applyThreadList, resetThreads, ...threads
  } = useThreads({
    serverChannels,
    canInServerChannel: roles.canInChannel,
    request: socketWait.request,
    onUnread: (id) => markChannelUnread(id),
    onRead: (id) => clearChannelUnread(id),
    onGone: (ids, parentId) => {
      ids.forEach(forgetChannelMessages);
      if (!activeMainPanel.value.channelId || !ids.includes(activeMainPanel.value.channelId)) return;
      if (channels.value.some(({ id }) => id === parentId)) setActiveChannel(parentId);
      else setFallbackActiveTextChannel(channels.value);
    },
    onChanged: (thread) => showThread(thread),
    onDeleted: (threadId, parentId) => removeThread(threadId, parentId)
  });
  const {
    handlers: messageHandlers, markChannelUnread, showThread, removeThread, clearChannelUnread, markActiveChannelReadFromMessages, applyUnreadStatesFromServer, pruneUnreadChannels,
    getMessages, showHistoryWhenAllowed, forgetChannelMessages, resetMessages, ...channelMessages
  } = useMessages({
    currentUser,
    channels,
    activeChannelId,
    activeMainPanel,
    lastError,
    isInboxOpen: () => inboxOpen,
    isFollowed: (threadId) => threads.followedThreadIds.value.has(threadId),
    hasThreads: () => threads.hasThreadSupport.value,
    canInChannel: threads.canInChannel,
    send,
    normalizeMessageReactions,
    normalizeIncomingMessage,
    normalizeIncomingMessages,
    playNewMessageNotificationSound
  });
  const { uploadFileOverWebSocket, completeUploads, ...uploads } = useUploads({ ...socketWait, isSocketOpen, send, sendRaw });
  const { handlers: folderHandlers, ...folders } = useFolders({ lastError, send, uploadFileOverWebSocket, completeUploads });
  const { handlers: adminHandlers, resetServerAdmin, ...serverAdmin } = useServerAdmin({
    server,
    serverRoles: roles.serverRoles,
    lastError,
    send,
    applyServerState,
    request: socketWait.request
  });

  const handlers: MessageHandlers = {
    ...roleHandlers, ...memberHandlers, ...messageHandlers, ...folderHandlers, ...adminHandlers, ...joinHandlers, ...threadHandlers,
    channels_marked_read: ({ channel_ids }: { channel_ids: string[] }) => channel_ids.forEach(clearChannelUnread),
    channel_permissions: (payload) => {
      applyChannelPermissions(payload);
      showHistoryWhenAllowed();
    },
    role_preview: (payload) => {
      roles.applyRolePreview(payload);
      showHistoryWhenAllowed();
    }
  };

  const getLastActiveChannelStorageKey = (serverAddress: string) => `lastActiveChannel:${serverAddress}`;

  const getSavedActiveChannelId = (serverAddress: string | null | undefined): string | null => {
    if (!serverAddress) {
      return null;
    }

    const storedChannelId = localStorage.getItem(getLastActiveChannelStorageKey(serverAddress));
    return storedChannelId && storedChannelId.trim() ? storedChannelId : null;
  };

  const persistActiveChannelId = (channelId: string | null, serverAddress: string | null = getActiveConnectionAddress()) => {
    if (!serverAddress) {
      return;
    }

    const storageKey = getLastActiveChannelStorageKey(serverAddress);

    if (channelId && channelId.trim()) {
      localStorage.setItem(storageKey, channelId);
      return;
    }

    localStorage.removeItem(storageKey);
  };

  const getValidSavedActiveTextChannel = (availableChannels: Channel[], serverAddress: string | null = getActiveConnectionAddress()): Channel | null => {
    const savedChannelId = getSavedActiveChannelId(serverAddress);
    if (!savedChannelId) {
      return null;
    }

    return availableChannels.find((channel: Channel) => channel.id === savedChannelId && canStayOpen(channel)) || null;
  };

  /** Whether it is still open after a reconnect or a restart. */
  const canStayOpen = (channel: Channel) => hasMessages(channel.type) || channel.type === 'forum';

  const activateChannel = (channel: Channel | null) => {
    if (channel?.type === 'forum') {
      activeChannelId.value = channel.id;
      activeMainPanel.value = { type: 'forum', channelId: channel.id };
      persistActiveChannelId(channel.id);
      return;
    }
    if (channel && hasMessages(channel.type)) {
      activeChannelId.value = channel.id;
      activeMainPanel.value = { type: 'text', channelId: channel.id };
      persistActiveChannelId(channel.id);
      if (!inboxOpen) clearChannelUnread(channel.id);
      getMessages(channel.id);
      return;
    }

    activeChannelId.value = null;
    activeMainPanel.value = { type: 'text', channelId: null };
    persistActiveChannelId(null);
  };

  const heartbeat = createHeartbeat();
  let incoming: ReturnType<typeof createIncoming> | null = null;

  let reconnectTimer: number | null = null;
  let reconnectAttempts = 0;
  let isIntentionalDisconnect = false;

  const requestServerRefresh = () => {
    send('get_server');
  };

  const scheduleReconnect = (url: string) => {
    if (reconnectTimer) return;
    
    isConnecting.value = true;
    
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      reconnectAttempts++;
      connect(url, false); 
    }, reconnectDelay(reconnectAttempts));
  };

  let connectedUrl: string | null = null;

  const connect = (address?: string, isAutoStartup: boolean = false) => {
    isIntentionalDisconnect = false;
    lastDisconnectWasIntentional.value = false;
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    let wsUrl = address;
    if (!wsUrl) {
      // Use wss:// and the current hostname, fallback to localhost:1337
      let host = window.location.hostname || 'localhost';
      if (host === '0.0.0.0') {
        host = 'localhost';
      }
      const port = DEFAULT_SERVER_PORT; // Assuming server is on 1337
      // Use wss:// if the page is loaded over https, otherwise ws://
      const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
      wsUrl = `${protocol}${host}:${port}`;
    }

    wsUrl = normalizeServerAddress(wsUrl);

    // Browsers add a slash to ws.url, so compare what we asked for.
    if (ws.value && connectedUrl === wsUrl && (currentUser.value || isConnecting.value || isAuthPending.value)) return;
    // While reconnecting there is no socket, but the state still belongs to the previous server.
    if (ws.value || (connectedUrl && connectedUrl !== wsUrl)) disconnect({ keepCall: connectedUrl !== wsUrl });
    connectedUrl = wsUrl;
    
    isIntentionalDisconnect = false;
    lastDisconnectWasIntentional.value = false;
    
    const connection = savedConnections.value.find(c => c.address === wsUrl);
    activeConnectionId.value = connection ? connection.id : null;
    
    localStorage.setItem('lastUsedServer', wsUrl);
    
    isConnecting.value = true;
    isAuthPending.value = false;
    isInitialSyncPending.value = false;
    hasReceivedInitialChannels.value = false;
    hasReceivedInitialMemberList.value = false;
    heartbeat.stop();
    const socket = new WebSocket(wsUrl);
    ws.value = socket;
    
    let hasConnectedOnce = false;
    const messages = createIncoming({
      getContext: createWsMessageNormalizationContext,
      deliver: (data, normalized) => {
        if (ws.value !== socket || data.type === 'pong') return;
        handleMessage(data, normalized).catch((error) => console.error('Could not handle a server message:', error));
        emitServerEvent(data);
        if (!callPark.isParked()) emitCallEvent(data);
      }
    });
    incoming = messages;

    socket.onopen = () => {
      if (ws.value !== socket) return;
      hasConnectedOnce = true;
      isConnected.value = true;
      isConnecting.value = false;
      connectionError.value = null;
      reconnectAttempts = 0;
      
      if (profile.localUsername.value) {
        authenticate(profile.localUsername.value);
      }

      heartbeat.start(socket);
    };
    
    socket.onclose = () => {
      if (ws.value !== socket) return;
      lastDisconnectWasIntentional.value = false;
      isConnected.value = false;
      isConnecting.value = false;
      isAuthPending.value = false;
      isInitialSyncPending.value = false;
      hasReceivedInitialChannels.value = false;
      hasReceivedInitialMemberList.value = false;
      ws.value = null;
      messages.close();
      
      heartbeat.stop();
      
      if (!isIntentionalDisconnect) {
        connectionError.value = 'Connection lost. Reconnecting...';
        if (isAutoStartup && !hasConnectedOnce) {
          connectionError.value = 'Failed to connect to server.';
          return;
        }
        
        scheduleReconnect(wsUrl);
      } else {
        connectionError.value = null;
      }
    };
    
    socket.onerror = (error) => {
      if (ws.value !== socket) return;
      isConnecting.value = false;
      isAuthPending.value = false;
      isInitialSyncPending.value = false;
      hasReceivedInitialChannels.value = false;
      hasReceivedInitialMemberList.value = false;
      connectionError.value = 'WebSocket connection error.';
      console.error('WebSocket error:', error);
    };
    
    socket.onmessage = (event) => {
      if (ws.value !== socket) return;
      heartbeat.answered();
      const raw = typeof event.data === 'string' ? event.data : String(event.data);
      messages.push(raw);
    };
  };

  /** Offers this connection to the call, if one goes on here. */
  const parkCall = (): boolean => {
    const connection = savedConnections.value.find(({ id }) => id === activeConnectionId.value);
    if (!connection || !currentUser.value || !callPark.wants()) return false;
    const isSignedIn = isSocketOpen() && !isAuthPending.value;
    const waiting = incoming?.close() ?? [];
    callPark.keep({
      connection: { id: connection.id, address: connection.address, name: connection.name },
      socket: isSignedIn ? ws.value : null,
      waiting,
      currentUser: currentUser.value,
      server: server.value,
      users: members.users.value,
      channels: channels.value,
      roles: exportRoles(),
      isKnownServer: (serverId, url) => !unexpectedAddress(serverId, url),
      signIn: async () => {
        const { auth, payload } = await createAuthRequest(profile.localUsername.value ?? '');
        return { request: payload, respond: auth.respond };
      }
    });
    return isSignedIn;
  };

  const disconnect = ({ keepCall = false } = {}) => {
    const isSocketKept = keepCall && parkCall();
    connectedUrl = null;
    isIntentionalDisconnect = true;
    lastDisconnectWasIntentional.value = true;
    isAuthPending.value = false;
    isInitialSyncPending.value = false;
    hasReceivedInitialChannels.value = false;
    hasReceivedInitialMemberList.value = false;
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    heartbeat.stop();

    incoming?.close();
    incoming = null;
    if (ws.value) {
      if (!isSocketKept) {
        ws.value.onclose = null;
        ws.value.close();
      }
      ws.value = null;
    }
    isConnected.value = false;
    isConnecting.value = false;
    activeConnectionId.value = null;
    categories.value = [];
    channels.value = [];
    resetThreads();
    uncategorizedCategoryDeleted.value = false;
    activeChannelId.value = null;
    activeMainPanel.value = { type: 'text', channelId: null };
    resetMessages();
    folders.folderFiles.value = {};
    members.users.value = [];
    resetRoles();
    members.onlineUserIds.value.clear();
    currentUser.value = null;
    server.value = null;
    resetServerAdmin();
    closeJoinRequest();
    emitServerReset();
  };

  const handleMessage = async (message: any, normalized = false) => {
    const { type, payload } = message;

    // Notify listeners
    messageListeners.value.forEach(listener => listener(message));

    const handle = Object.prototype.hasOwnProperty.call(handlers, type) ? handlers[type] : null;
    if (handle) return handle(payload, normalized);

    switch (type) {
      case 'auth:challenge': {
        const socket = ws.value;
        const auth = socket && pendingAuth.get(socket);
        if (!socket || !auth || !isAuthPending.value) break;
        pendingAuth.delete(socket);
        try {
          const serverId = typeof payload.serverId === 'string' ? payload.serverId : '';
          const known = serverId ? unexpectedAddress(serverId, socket.url) : null;
          if (known && !window.confirm(`${new URL(socket.url).host} says it is the server you already use at ${known.join(', ')}.\n\nOnly continue if you know that this server has a second address or has moved. Otherwise someone may be trying to sign in there as you.`)) {
            isAuthPending.value = false;
            isConnecting.value = false;
            lastError.value = 'Sign-in cancelled: this server uses the identity of another server you know.';
            break;
          }
          const response = await auth.respond(payload, socket.url);
          if (ws.value !== socket) break;
          if (serverId) rememberServer(serverId, socket.url);
          send('auth:response', response);
        } catch {
          if (ws.value !== socket) break;
          isAuthPending.value = false;
          lastError.value = 'Could not sign the identity challenge. Reconnect to try again.';
        }
        break;
      }

      case 'dm:registered':
        inbox.registered(payload.id);
        break;
      case 'authenticated':
        finishJoining();
        if (payload.inbox === 1) inbox.register();
        isConnecting.value = false;
        isAuthPending.value = false;
        currentUser.value = normalized ? payload.user as User : normalizeUser(payload.user);
        hasReceivedInitialChannels.value = false;
        hasReceivedInitialMemberList.value = false;
        isInitialSyncPending.value = true;
        setPermissionsVersion(payload.permissionsVersion);
        members.pendingPresenceStatus.value = normalizePresenceStatus(currentUser.value.status);
        currentUserRole.value = currentUser.value.role || 'user';
        removeLegacyStoredAvatar();
        profile.saveLocalStatusEmoji(currentUser.value.status_emoji || null);
        profile.saveLocalStatusText(currentUser.value.status_text || null);
        if (payload.server) {
          applyServerState(payload.server);
        }
        if (roles.currentUserHasPermission('manage_storage_settings')) {
          serverAdmin.requestServerStorageSettings();
        }
        serverAdmin.requestServerRoles();
        profile.saveLocalUsername(payload.user.account_name || payload.user.username);
        getChannels();
        break;
        
      case 'SERVER_SETTINGS_UPDATED':
      case 'server_settings_updated':
      case 'SERVER_UPDATED':
        if (payload.server) {
          applyServerState(payload.server);
        }
        break;

      case 'server_state':
        if (payload.server) {
          applyServerState(payload.server);
        }
        break;

      case 'moderation_action_enforced': {
        const incomingAction = payload.actionType || payload.action;
        const action = incomingAction === 'ban' ? 'ban' : 'kick';
        const reasonText = describeRemoval(payload);
        moderationNotice.value = {
          action,
          title: action === 'ban' ? 'You were banned' : 'You were kicked',
          message:
            action === 'ban'
              ? `A moderator banned you from this server.${reasonText}`
              : `A moderator kicked you from this server.${reasonText}`
        };
        removeCurrentServerAndFallback();
        break;
      }

      case 'auth:banned': {
        isConnecting.value = false;
        isAuthPending.value = false;
        isInitialSyncPending.value = false;
        hasReceivedInitialChannels.value = false;
        hasReceivedInitialMemberList.value = false;
        const reasonText = describeRemoval(payload);
        moderationNotice.value = {
          action: 'ban',
          title: 'Access denied (banned)',
          message: `You are banned from this server.${reasonText}`
        };
        removeCurrentServerAndFallback();
        break;
      }
        
      case 'channels_list':
        categories.value = payload.categories;
        channels.value = sortChannels(payload.channels);
        uncategorizedCategoryDeleted.value = payload.uncategorized_category_deleted === true;
        applyChannelPermissions(payload.permissions);
        applyThreadList(payload);
        applyUnreadStatesFromServer(payload.unreadStates as ChannelUnreadState[] | undefined);
        pruneUnreadChannels(channels.value);
        hasReceivedInitialChannels.value = true;
        updateInitialSyncPending();
        
        if (!activeChannelId.value) {
          const restoredChannel = getValidSavedActiveTextChannel(channels.value);
          if (restoredChannel) {
            activateChannel(restoredChannel);
          } else {
            setFallbackActiveTextChannel(payload.channels || []);
          }
        } else {
          const activeChannel = channels.value.find((c: Channel) => c.id === activeChannelId.value);
          if (activeChannel && canStayOpen(activeChannel)) {
            // Re-fetch messages for active channel in case we missed any while disconnected
            persistActiveChannelId(activeChannel.id);
            if (hasMessages(activeChannel.type)) getMessages(activeChannelId.value);
          } else {
            setFallbackActiveTextChannel(payload.channels || []);
          }
        }
        break;
        
      case 'channel_created':
        channels.value = channelsAfter(channels.value, type, payload)!;
        if (payload.channel?.category_id == null) {
          uncategorizedCategoryDeleted.value = false;
        }
        break;

      case 'category_created':
        categories.value.push(payload.category);
        categories.value.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        break;

      case 'channels_reordered':
        channels.value = sortChannels(payload.channels);
        pruneUnreadChannels(channels.value);
        break;

      case 'categories_reordered':
        categories.value = Array.isArray(payload.categories)
          ? [...payload.categories].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
          : [];
        break;

      case 'category_deleted': {
        const nextCategories = Array.isArray(payload.categories) ? payload.categories : null;
        const deletedCategoryId = payload.category_id as string | undefined;

        if (nextCategories) {
          categories.value = [...nextCategories].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        } else if (deletedCategoryId) {
          categories.value = categories.value.filter((category) => category.id !== deletedCategoryId);
        }

        break;
      }

      case 'uncategorized_category_deleted':
        uncategorizedCategoryDeleted.value = true;
        break;

      case 'channel_deleted': {
        const deletedChannelId = payload.channel_id as string;
        if (!deletedChannelId) break;

        const deletedChannel = channels.value.find((c: Channel) => c.id === deletedChannelId);
        channels.value = channelsAfter(channels.value, type, payload)!;
        forgetThreadsOf(deletedChannelId);
        forgetChannelMessages(deletedChannelId);
        delete folders.folderFiles.value[deletedChannelId];

        if (deletedChannel && canStayOpen(deletedChannel) && activeChannelId.value === deletedChannelId) {
          setFallbackActiveTextChannel(channels.value);
        } else if (deletedChannel?.type === 'folder' && activeMainPanel.value.type === 'folder' && activeMainPanel.value.channelId === deletedChannelId) {
          setFallbackActiveTextChannel(channels.value);
        } else if ((deletedChannel?.type === 'voice' || deletedChannel?.type === 'drive') && activeMainPanel.value.type === 'voice' && activeMainPanel.value.channelId === deletedChannelId) {
          setFallbackActiveTextChannel(channels.value);
        }
        break;
      }

      case 'error':
        isConnecting.value = false;
        isAuthPending.value = false;
        if (!currentUser.value) {
          isInitialSyncPending.value = false;
          hasReceivedInitialChannels.value = false;
          hasReceivedInitialMemberList.value = false;
        }
        lastError.value = payload.message;
        console.error('Server error:', payload.message);
        break;
        
    }
  };

  const createAuthRequest = async (username: string) => {
    const auth = await prepareAuthentication();
    if (localAvatar.value === null) await initializeStoredAvatar();
    if (localDriverAvatar.value === null) await initializeStoredDriverAvatar();
    return {
      auth,
      payload: {
        username,
        publicKey: auth.publicKey,
        previousKeyIds: auth.previousKeyIds,
        avatarUrl: getAuthAvatarDataUrl(),
        driverAvatarUrl: getAuthDriverAvatarDataUrl(),
        statusEmoji: profile.localStatusEmoji.value,
        statusText: profile.localStatusText.value
      }
    };
  };

  const authenticate = async (username: string) => {
    isAuthPending.value = true;
    isInitialSyncPending.value = false;
    hasReceivedInitialChannels.value = false;
    hasReceivedInitialMemberList.value = false;
    lastError.value = null;
    try {
      const socket = ws.value;
      if (!socket) throw new Error('Not connected');
      const { auth, payload } = await createAuthRequest(username);
      if (socket !== ws.value) return;
      pendingAuth.set(socket, auth);
      // Always with `join`: it tells the server that this app can ask for an invite or a password.
      send('auth:request', { ...payload, join: getJoinCredentials() });
      if (!ws.value || ws.value.readyState !== WebSocket.OPEN || !isConnected.value) {
        throw new Error('WebSocket is not connected during authentication request');
      }
    } catch (e) {
      isAuthPending.value = false;
      lastError.value = identity.identityLoadError.value || 'Could not start authentication. Check your identity vault and connection.';
      console.error("Authentication request failed", e);
    }
  };

  const getChannels = () => {
    // Says that this app can show threads and forums. Older servers ignore it.
    send('get_channels', { threads: true });
  };

  const requestModerationState = () => {
    send('get_moderation_state');
  };

  const setFallbackActiveTextChannel = (availableChannels: Channel[]) => {
    const firstTextChannel = availableChannels.find((c: Channel) => c.type === 'text' || c.type === 'rss');
    activateChannel(firstTextChannel || null);
  };

  const clearError = () => {
    lastError.value = null;
  };

  const clearModerationNotice = () => {
    moderationNotice.value = null;
  };

  const setActiveChannel = (channel_id: string) => {
    const channel = channels.value.find((c) => c.id === channel_id);
    if (channel?.type === 'folder') {
      activeChannelId.value = channel_id;
      activeMainPanel.value = { type: 'folder', channelId: channel_id };
      folders.requestFolderFiles(channel_id);
      return;
    }

    activateChannel(channel && canStayOpen(channel) ? channel : null);
  };

  /** Whether the member has the messages of this channel in front of them. */
  const isReadingChannel = (channelId: string) => !inboxOpen && activeMainPanel.value.type === 'text'
    && activeMainPanel.value.channelId === channelId && !document.hidden && document.hasFocus();

  const setActiveVoicePanel = (channel_id: string) => {
    activeMainPanel.value = { type: 'voice', channelId: channel_id };
  };

  const activeServerChannels = computed(() => {
    return serverChannels.value.filter((channel) => roles.isChannelShown(channel.id));
  });
  const isChannelShown = (channelId: string) => roles.isChannelShown(threads.threads.value.get(channelId)?.parent_id ?? channelId);

  const activeServerCategories = computed(() => {
    return (categories.value || []).filter((category) => roles.isCategoryShown(category.id));
  });

  return {
    isConnected,
    lastDisconnectWasIntentional,
    isConnecting,
    isAuthPending,
    isInitialSyncPending,
    connectionError,
    currentUser,
    currentUserRole,
    server,
    uncategorizedCategoryDeleted,
    lastError,
    savedConnections,
    activeConnectionId,
    ...identity,
    ...joining,
    ...connections,
    ...profile,
    ...roles,
    ...threads,
    isChannelShown,
    ...members,
    ...channelMessages,
    ...uploads,
    ...folders,
    ...serverAdmin,
    request: socketWait.request,
    requestModerationState,
    normalizeIncomingMessage,
    normalizeUser,
    /** Where the open server answers HTTP. */
    getServerUrl: () => resolveConnectedServerBaseUrl(),
    inbox: inbox.state,
    setInboxOpen(open: boolean) {
      const returning = inboxOpen && !open;
      inboxOpen = open;
      if (returning && activeChannelId.value) markActiveChannelReadFromMessages(activeChannelId.value);
    },
    moderationNotice,
    categories,
    channels,
    activeChannelId,
    activeMainPanel,
    activeServerChannels,
    activeServerCategories,
    connect,
    disconnect: () => disconnect(),
    authenticate,
    serverPermissionKeys: SERVER_PERMISSION_KEYS,
    allServerPermissions: ALL_SERVER_PERMISSIONS,
    serverPermissionMetadata: SERVER_PERMISSION_METADATA,
    serverPermissionCategoryLabels: SERVER_PERMISSION_CATEGORY_LABELS,
    requestServerRefresh,
    clearError,
    clearModerationNotice,
    setActiveChannel,
    isReadingChannel,
    setActiveVoicePanel,
    send,
    sendRaw,
    ws,
    addMessageListener,
    removeMessageListener
  };
});
