import type {
  Message,
  MessageReaction,
  MessageReplyReference,
  PresenceStatus,
  SavedConnection,
  ServerRole,
  User
} from '../stores/chat';
import { applyMessageOrigin } from './messageOrigins';
import { normalizeServerPermissions } from './serverPermissions';

export const WS_MESSAGE_WORKER_THRESHOLD = 64 * 1024;
export const DEFAULT_SERVER_PORT = '1337';

export interface WsMessageNormalizationContext {
  currentUserId: string | null;
  activeConnectionId: string | null;
  savedConnections: ReadonlyArray<Pick<SavedConnection, 'id' | 'address'>>;
  origin: string;
}

export interface WsMessageNormalizationResult {
  message: any;
  normalized: boolean;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

export const isLocalServerHostname = (hostname: string) => {
  const normalizedHostname = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return LOCALHOST_HOSTNAMES.has(normalizedHostname);
};

export const normalizeServerAddress = (address: string) => {
  const wsUrl = address.trim();
  if (!wsUrl) return wsUrl;

  const hasProtocol = /^wss?:\/\//i.test(wsUrl);
  const rawAddress = hasProtocol ? wsUrl.replace(/^wss?:\/\//i, '') : wsUrl;
  const [rawHostAndPort = '', ...pathParts] = rawAddress.split('/');
  const normalizedHostAndPort = rawHostAndPort.replace(/^0\.0\.0\.0(?=[:$])/i, 'localhost');
  const hostMatch = normalizedHostAndPort.match(/^\[([^\]]+)\](?::(\d+))?$/);
  const hostForProtocol = hostMatch
    ? hostMatch[1] || ''
    : normalizedHostAndPort.replace(/:(\d+)$/, '');
  const protocol = hasProtocol
    ? (wsUrl.toLowerCase().startsWith('wss://') ? 'wss://' : 'ws://')
    : (isLocalServerHostname(hostForProtocol) ? 'ws://' : 'wss://');
  const hasPort = hostMatch ? Boolean(hostMatch[2]) : /:\d+$/.test(normalizedHostAndPort);
  const normalizedPath = pathParts.length > 0 ? `/${pathParts.join('/')}` : '';

  return `${protocol}${normalizedHostAndPort}${hasPort ? '' : `:${DEFAULT_SERVER_PORT}`}${normalizedPath}`;
};

export const getHttpBaseFromWsAddress = (address: string, fallbackOrigin: string) => {
  try {
    const normalizedAddress = normalizeServerAddress(address);
    const wsUrl = new URL(normalizedAddress);
    const protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
    return `${protocol}//${wsUrl.host}`;
  } catch {
    return fallbackOrigin;
  }
};

export const resolveConnectedServerBaseUrl = (
  wsAddress: string | null | undefined,
  context: WsMessageNormalizationContext
) => {
  if (wsAddress) {
    return getHttpBaseFromWsAddress(wsAddress, context.origin);
  }

  const activeConnection = context.activeConnectionId
    ? context.savedConnections.find((connection) => connection.id === context.activeConnectionId)
    : null;

  return activeConnection
    ? getHttpBaseFromWsAddress(activeConnection.address, context.origin)
    : context.origin;
};

export const resolveUserAvatarUrl = (
  avatarUrl: string | null | undefined,
  context: WsMessageNormalizationContext
) => {
  const url = (avatarUrl || '').trim();
  if (!url) {
    return null;
  }

  if (/^(data:|blob:|https?:\/\/|\/\/)/i.test(url)) {
    return url;
  }

  const normalizedPath = url.startsWith('/') ? url : `/${url}`;
  if (!/^\/(user-avatars|driver-avatars|files\/user-avatars|files\/driver-avatars)\//i.test(normalizedPath)) {
    return normalizedPath;
  }

  const activeConnection = context.activeConnectionId
    ? context.savedConnections.find((connection) => connection.id === context.activeConnectionId)
    : null;

  if (!activeConnection?.address) {
    return `${context.origin}${normalizedPath}`;
  }

  try {
    const rawAddress = activeConnection.address.trim();
    const wsAddress = /^wss?:\/\//i.test(rawAddress) ? rawAddress : `ws://${rawAddress}`;
    const parsed = new URL(wsAddress);
    const httpProtocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    return `${httpProtocol}//${parsed.host}${normalizedPath}`;
  } catch {
    return `${context.origin}${normalizedPath}`;
  }
};

export const normalizeServerRole = (role: any): ServerRole | null => {
  if (!role || typeof role !== 'object') {
    return null;
  }

  const id = typeof role.id === 'string' ? role.id : '';
  const serverId = typeof role.serverId === 'string'
    ? role.serverId
    : (typeof role.server_id === 'string' ? role.server_id : '');
  const key = typeof role.key === 'string' ? role.key : '';
  const normalizedName = typeof role.name === 'string' ? role.name.trim() : '';
  const rawColor = typeof role.color === 'string' ? role.color.trim() : '';

  if (!id || !serverId || !key) {
    return null;
  }

  return {
    id,
    serverId,
    key,
    name: normalizedName || key,
    color: /^#([0-9a-fA-F]{6})$/.test(rawColor) ? rawColor.toLowerCase() : null,
    permissions: normalizeServerPermissions(key, role.permissions, { fallbackToLegacy: true }),
    isDefault: role.isDefault === true || role.is_default === true || role.is_default === 1,
    isDeletable: role.isDeletable === true || role.is_deletable === true || role.is_deletable === 1,
    mentionable: role.mentionable === true,
    position: Number.isFinite(Number(role.position)) ? Number(role.position) : 0,
    createdAt: typeof role.createdAt === 'string'
      ? role.createdAt
      : (typeof role.created_at === 'string' ? role.created_at : null),
    updatedAt: typeof role.updatedAt === 'string'
      ? role.updatedAt
      : (typeof role.updated_at === 'string' ? role.updated_at : null)
  };
};

export const normalizeServerRoles = (roles: unknown): ServerRole[] => {
  if (!Array.isArray(roles)) {
    return [];
  }

  return roles
    .map((role) => normalizeServerRole(role))
    .filter((role): role is ServerRole => Boolean(role))
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
};

export const normalizePresenceStatus = (status: unknown): PresenceStatus => {
  return status === 'idle' || status === 'dnd' || status === 'invisible' ? status : 'online';
};

const getNormalizedUserStatus = (user: any): PresenceStatus => {
  return normalizePresenceStatus(
    user?.presence_status ?? user?.effective_presence_status ?? user?.status
  );
};

export const normalizeUser = (user: any, context: WsMessageNormalizationContext): User => {
  const normalizedRoles = normalizeServerRoles(user?.roles);
  const normalizedRoleIds = Array.isArray(user?.role_ids)
    ? user.role_ids.filter((roleId: unknown): roleId is string => typeof roleId === 'string' && roleId.trim().length > 0)
    : [];
  const statusEmoji = typeof user?.status_emoji === 'string' && user.status_emoji.trim().length > 0
    ? user.status_emoji.trim()
    : null;
  const statusText = typeof user?.status_text === 'string' && user.status_text.trim().length > 0
    ? user.status_text.trim()
    : null;

  return {
    ...user,
    avatar_url: resolveUserAvatarUrl(user?.avatar_url, context),
    avatar_mime_type: user?.avatar_mime_type || null,
    driver_avatar_url: resolveUserAvatarUrl(user?.driver_avatar_url, context),
    driver_avatar_mime_type: user?.driver_avatar_mime_type || null,
    status_emoji: statusEmoji,
    status_text: statusText,
    status: getNormalizedUserStatus(user),
    role: typeof user?.role === 'string' && user.role.trim() ? user.role : 'user',
    role_ids: normalizedRoleIds,
    roles: normalizedRoles
  };
};

export const resolveAttachmentUrl = (
  attachmentUrl: string | null | undefined,
  wsAddress: string | null | undefined,
  context: WsMessageNormalizationContext
) => {
  const url = (attachmentUrl || '').trim();
  if (!url) {
    return null;
  }

  if (/^(data:|blob:|https?:\/\/|\/\/)/i.test(url)) {
    return url;
  }

  const normalizedPath = url.startsWith('/') ? url : `/${url}`;
  return `${resolveConnectedServerBaseUrl(wsAddress, context)}${normalizedPath}`;
};

export const normalizeMessageAttachments = (
  message: Message,
  wsAddress: string | null | undefined,
  context: WsMessageNormalizationContext
): Message => {
  if (!Array.isArray(message.attachments) || message.attachments.length === 0) {
    return message;
  }

  return {
    ...message,
    attachments: message.attachments.map((attachment) => ({
      ...attachment,
      url: resolveAttachmentUrl(attachment.url, wsAddress, context)
    }))
  };
};

export const normalizeMessageReactions = (
  reactions: unknown,
  context: WsMessageNormalizationContext
): MessageReaction[] => {
  if (!Array.isArray(reactions)) {
    return [];
  }

  return reactions
    .map((reaction): MessageReaction | null => {
      if (!reaction || typeof reaction !== 'object') {
        return null;
      }

      const emoji = typeof (reaction as { emoji?: unknown }).emoji === 'string'
        ? (reaction as { emoji: string }).emoji.trim()
        : '';
      const userIds = Array.isArray((reaction as { user_ids?: unknown }).user_ids)
        ? (reaction as { user_ids: unknown[] }).user_ids.filter((userId): userId is string => typeof userId === 'string' && userId.trim().length > 0)
        : [];
      const rawCount = (reaction as { count?: unknown }).count;
      const count = typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? Math.max(0, Math.floor(rawCount))
        : userIds.length;

      if (!emoji || count <= 0) {
        return null;
      }

      const currentUserId = context.currentUserId;
      const reactedByCurrentUser = (reaction as { reacted_by_current_user?: unknown }).reacted_by_current_user === true
        || Boolean(currentUserId && userIds.includes(currentUserId));

      return {
        emoji,
        count,
        reacted_by_current_user: reactedByCurrentUser
      };
    })
    .filter((reaction): reaction is MessageReaction => Boolean(reaction))
    .sort((a, b) => a.emoji.localeCompare(b.emoji));
};

/** Older servers do not say whom a message mentions. */
export const normalizeMessageMentions = (mentions: unknown): Message['mentions'] => {
  if (!mentions || typeof mentions !== 'object') return undefined;
  const { users, roles, everyone } = mentions as { users?: unknown; roles?: unknown; everyone?: unknown };
  const ids = (list: unknown) => Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  return { users: ids(users), roles: ids(roles), everyone: everyone === true };
};

export const normalizeMessageShape = <T extends Message | MessageReplyReference>(
  message: T,
  context: WsMessageNormalizationContext
): T => {
  return {
    ...message,
    reactions: normalizeMessageReactions((message as { reactions?: unknown }).reactions, context)
  } as T;
};

export const normalizeIncomingMessage = (
  message: Message,
  wsAddress: string | null | undefined,
  context: WsMessageNormalizationContext
): Message => {
  const normalizedMessage = applyMessageOrigin(normalizeMessageShape(
    normalizeMessageAttachments({ ...message, mentions: normalizeMessageMentions(message.mentions) }, wsAddress, context),
    context
  ), (url) => resolveAttachmentUrl(url, wsAddress, context));

  if (!normalizedMessage.reply_to_message) {
    return normalizedMessage;
  }

  return {
    ...normalizedMessage,
    reply_to_message: normalizeMessageShape(
      normalizeMessageAttachments(normalizedMessage.reply_to_message as Message, wsAddress, context),
      context
    )
  };
};

export const normalizeIncomingMessages = (
  incomingMessages: Message[],
  wsAddress: string | null | undefined,
  context: WsMessageNormalizationContext
) => {
  return incomingMessages.map((message) => normalizeIncomingMessage(message, wsAddress, context));
};

const USER_MESSAGE_TYPES = new Set<string>([
  'authenticated',
  'member_roles_updated',
  'presence_updated',
  'user_presence_updated',
  'status_profile_updated',
  'user_online',
  'user_updated',
  'role_updated'
]);

export const normalizeIncomingWsMessage = (
  message: any,
  context: WsMessageNormalizationContext
): WsMessageNormalizationResult => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { message, normalized: false };
  }

  const { type, payload } = message as { type?: unknown; payload?: unknown };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { message, normalized: false };
  }
  const payloadRecord = payload as Record<string, any>;

  if (type === 'messages_list') {
    const rawMessages = payloadRecord.messages;
    if (!rawMessages) {
      return {
        message: { ...message, payload: { ...payloadRecord, messages: [] } },
        normalized: true
      };
    }
    if (!Array.isArray(rawMessages)) {
      return { message, normalized: false };
    }
    return {
      message: {
        ...message,
        payload: {
          ...payloadRecord,
          messages: normalizeIncomingMessages(rawMessages as Message[], undefined, context)
        }
      },
      normalized: true
    };
  }

  if (type === 'new_message') {
    const rawMessage = payloadRecord.message;
    if (!rawMessage || typeof rawMessage !== 'object') {
      return { message, normalized: false };
    }
    return {
      message: {
        ...message,
        payload: {
          ...payloadRecord,
          message: normalizeIncomingMessage(rawMessage as Message, undefined, context)
        }
      },
      normalized: true
    };
  }

  if (type === 'message_reactions_updated') {
    return {
      message: {
        ...message,
        payload: {
          ...payloadRecord,
          reactions: normalizeMessageReactions(payloadRecord.reactions, context)
        }
      },
      normalized: true
    };
  }

  if (type === 'member_list') {
    const rawMembers = payloadRecord.members;
    if (!Array.isArray(rawMembers)) {
      return { message, normalized: false };
    }
    return {
      message: {
        ...message,
        payload: {
          ...payloadRecord,
          members: rawMembers.map((member: any) => normalizeUser(member, context))
        }
      },
      normalized: true
    };
  }

  if (typeof type === 'string' && USER_MESSAGE_TYPES.has(type)) {
    const rawUser = payloadRecord.user;
    if (!rawUser || typeof rawUser !== 'object') {
      return { message, normalized: false };
    }
    return {
      message: {
        ...message,
        payload: {
          ...payloadRecord,
          user: normalizeUser(rawUser, context)
        }
      },
      normalized: true
    };
  }

  return { message, normalized: false };
};
