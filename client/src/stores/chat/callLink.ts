import { effectScope, ref } from 'vue';
import { normalizeUser, type WsMessageNormalizationContext } from '../../utils/wsMessageCore';
import { createCallLists, type CallLists } from './callLists';
import { channelsAfter } from './channelList';
import { useMembers } from './members';
import { useRoles, type RolesState } from './roles';
import { createHeartbeat, createIncoming, reconnectDelay } from './socket';
import type { Channel, MessageHandlers, Server, User } from './types';

/** After this long without a connection the call is given up. */
const GIVE_UP_MS = 2 * 60_000;

/** The answers to a sign-in, prepared by the identity of this member. */
export type SignIn = {
  request: object;
  respond: (challenge: any, url: string) => Promise<object>;
};

export type ParkedCall = {
  connection: { id: string; address: string; name: string };
  /** Null while the connection is lost. */
  socket: WebSocket | null;
  /** Received, but not read yet. */
  waiting: string[];
  currentUser: User;
  server: Server | null;
  users: User[];
  channels: Channel[];
  roles: RolesState;
  isKnownServer: (serverId: string, url: string) => boolean;
  signIn: () => Promise<SignIn>;
};

type Listeners = {
  lists: CallLists;
  /** Before the state follows a message, and after it. */
  onMessage: (message: any) => void;
  onHandled: (message: any) => void;
  /** The connection is lost, but may come back. */
  onLost: () => void;
  /** The call cannot go on. */
  onEnd: (reason: string) => void;
};

/**
 * The connection to the server of a call while another server is open. It keeps what the call needs to know of that
 * server, and signs in again by itself after an outage.
 */
export const createCallLink = (call: ParkedCall, { lists: viewed, onMessage, onHandled, onLost, onEnd }: Listeners) => {
  const { connection } = call;
  const scope = effectScope(true);
  return scope.run(() => {
    const isConnected = ref(!!call.socket);
    const currentUser = ref<User | null>(call.currentUser);
    const server = ref<Server | null>(call.server);
    const channels = ref<Channel[]>(call.channels);
    let socket = call.socket;
    let isClosed = false;
    let isSignedIn = !!call.socket;
    let signingIn: SignIn | null = null;
    let attempts = 0;
    let lostAt = 0;
    let retryTimer: number | undefined;
    let incoming: ReturnType<typeof createIncoming>;
    const heartbeat = createHeartbeat();

    const getContext = (): WsMessageNormalizationContext => ({
      currentUserId: currentUser.value?.id ?? null,
      activeConnectionId: connection.id,
      savedConnections: [{ id: connection.id, address: connection.address }],
      origin: window.location.origin
    });
    const toUser = (user: any) => normalizeUser(user, getContext());

    const send = (type: string, payload: any = {}): boolean => {
      if (socket?.readyState !== WebSocket.OPEN || !isConnected.value) return false;
      socket.send(JSON.stringify({ type, payload }));
      return true;
    };

    const { handlers: roleHandlers, importState, applyChannelPermissions, setPermissionsVersion, ...roles } = useRoles({ server, currentUser });
    importState(call.roles);
    const { handlers: memberHandlers, users } = useMembers({
      currentUser,
      currentUserRole: ref(call.currentUser.role),
      send,
      normalizeUser: toUser,
      normalizeUsers: (list) => list.map(toUser),
      saveLocalStatusEmoji: () => {},
      saveLocalStatusText: () => {},
      onMemberList: () => {}
    });
    users.value = call.users;
    const lists = createCallLists(() => users.value);
    lists.copy(viewed);

    const close = () => {
      if (isClosed) return;
      isClosed = true;
      window.clearTimeout(retryTimer);
      heartbeat.stop();
      incoming?.close();
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
      }
      scope.stop();
    };

    const requestState = () => {
      send('get_channels');
      if (server.value) send('get_server_roles', { serverId: server.value.id });
    };

    const signIn = async (current: WebSocket) => {
      try {
        const prepared = await call.signIn();
        if (isClosed || socket !== current) return;
        signingIn = prepared;
        send('auth:request', prepared.request);
      } catch {
        if (!isClosed) onEnd('Could not sign in again.');
      }
    };

    const refused = (payload: any) => onEnd(payload?.message || 'The server does not let you in anymore.');
    const handlers: MessageHandlers = {
      ...roleHandlers,
      ...memberHandlers,
      'auth:challenge': async (payload) => {
        const current = socket;
        const prepared = signingIn;
        signingIn = null;
        if (!current || !prepared) return;
        if (typeof payload.serverId === 'string' && !call.isKnownServer(payload.serverId, current.url)) return onEnd('Another server answered at its address.');
        try {
          const response = await prepared.respond(payload, current.url);
          if (!isClosed && socket === current) send('auth:response', response);
        } catch {
          if (!isClosed) onEnd('Could not sign in again.');
        }
      },
      'auth:join_required': refused,
      'auth:banned': refused,
      moderation_action_enforced: (payload) => onEnd(payload.actionType === 'ban' ? 'You were banned.' : 'You were kicked.'),
      authenticated: (payload) => {
        isSignedIn = true;
        currentUser.value = toUser(payload.user);
        if (payload.server) server.value = payload.server;
        setPermissionsVersion(payload.permissionsVersion);
        requestState();
      },
      channel_permissions: (payload) => applyChannelPermissions(payload),
      channels_list: (payload) => applyChannelPermissions(payload.permissions),
      error: (payload) => {
        console.error('Error of the server of the call:', payload?.message);
        if (!isSignedIn) refused(payload);
      }
    };

    const deliver = (message: any, normalized: boolean) => {
      const { type, payload } = message;
      if (isClosed || type === 'pong') return;
      lists.handle(message);
      onMessage(message);
      if (isClosed) return;
      const next = channelsAfter(channels.value, type, payload);
      if (next) channels.value = next;
      if (Object.prototype.hasOwnProperty.call(handlers, type)) void handlers[type]!(payload, normalized);
      if (!isClosed) onHandled(message);
    };

    const lost = (event?: CloseEvent) => {
      if (isClosed) return;
      heartbeat.stop();
      incoming?.close();
      socket = null;
      signingIn = null;
      isSignedIn = false;
      if (event?.code === 4003) return onEnd('You are no longer a member.');
      if (isConnected.value || !lostAt) {
        lostAt = Date.now();
        isConnected.value = false;
        lists.clear();
        onLost();
      }
      if (Date.now() - lostAt > GIVE_UP_MS) return onEnd('The connection was lost.');
      retryTimer = window.setTimeout(open, reconnectDelay(attempts++));
    };

    const attach = (current: WebSocket) => {
      socket = current;
      incoming = createIncoming({ getContext, deliver });
      current.onmessage = ({ data }) => {
        heartbeat.answered();
        incoming.push(typeof data === 'string' ? data : String(data));
      };
      current.onerror = null;
      current.onclose = lost;
    };

    function open() {
      const current = new WebSocket(connection.address);
      attach(current);
      current.onopen = () => {
        attempts = 0;
        isConnected.value = true;
        heartbeat.start(current);
        void signIn(current);
      };
    }

    /** Takes over the connection. Separate, so that everybody knows this link before the first message. */
    const start = () => {
      if (!socket) return lost();
      attach(socket);
      heartbeat.start(socket);
      for (const raw of call.waiting) incoming.push(raw);
      // A large message may have been lost on the way.
      requestState();
    };

    return { connection, isConnected, currentUser, users, channels, lists, send, start, close, ...roles };
  })!;
};

export type CallLink = ReturnType<typeof createCallLink>;
