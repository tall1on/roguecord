import { getUserById, hydrateUserWithServerRoles } from '../../models';
import {
  buildDriverAvatarClientUrl,
  cleanupDriverAvatarReference,
  cleanupStaleS3DriverAvatars,
  type ParsedDriverAvatarDataUrl,
  storeDriverAvatar
} from '../../storage/driverAvatarStorage';
import {
  buildUserAvatarClientUrl,
  cleanupStaleS3UserAvatars,
  cleanupUserAvatarReference,
  type ParsedUserAvatarDataUrl,
  storeUserAvatar
} from '../../storage/userAvatarStorage';
import { connectionManager } from '../connectionManager';
import { getActiveServerId } from './permissionContext';
import { getPersistedS3Config, getStorageRuntimeConfig } from './storageConfig';

export const MAX_USER_AVATAR_SIZE_BYTES = 10 * 1024 * 1024;

export const MAX_DRIVER_AVATAR_SIZE_BYTES = 10 * 1024 * 1024;

export const sanitizeUsernameForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 64);
};

export const sanitizeStatusEmojiForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  return normalized.slice(0, 32);
};

export const sanitizeStatusTextForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 128);
};

export const getResolvedUser = async (userId: string) => {
  const user = await getUserById(userId);
  if (!user) return null;
  const persistedS3Config = await getPersistedS3Config();
  const avatar_url = await buildUserAvatarClientUrl({
    userId: user.id,
    avatarUrl: user.avatar_url,
    avatarStorageProvider: user.avatar_storage_provider,
    avatarStorageKey: user.avatar_storage_key,
    avatarStorageName: user.avatar_storage_name,
    avatarMimeType: user.avatar_mime_type,
    persistedS3Config
  });
  const driver_avatar_url = await buildDriverAvatarClientUrl({
    userId: user.id,
    driverAvatarUrl: user.driver_avatar_url,
    driverAvatarStorageProvider: user.driver_avatar_storage_provider,
    driverAvatarStorageKey: user.driver_avatar_storage_key,
    driverAvatarStorageName: user.driver_avatar_storage_name,
    driverAvatarMimeType: user.driver_avatar_mime_type,
    persistedS3Config
  });
  const resolvedUser = { ...user, avatar_url, driver_avatar_url };
  const serverId = await getActiveServerId();
  if (!serverId) return { ...resolvedUser, role_ids: [], roles: [] };
  return hydrateUserWithServerRoles(serverId, resolvedUser as any);
};

export const persistUserAvatar = async (input: {
  userId: string;
  parsedAvatar: ParsedUserAvatarDataUrl | null;
  existingUser: {
    avatar_url: string | null;
    avatar_storage_provider: 'data_dir' | 's3' | null;
    avatar_storage_key: string | null;
    avatar_storage_name: string | null;
  };
}) => {
  const runtimeStorage = await getStorageRuntimeConfig();
  const persistedS3Config = await getPersistedS3Config();

  if (!input.parsedAvatar) {
    await cleanupUserAvatarReference({
      userId: input.userId,
      avatarUrl: input.existingUser.avatar_url,
      avatarStorageProvider: input.existingUser.avatar_storage_provider,
      avatarStorageKey: input.existingUser.avatar_storage_key,
      avatarStorageName: input.existingUser.avatar_storage_name,
      persistedS3Config
    });
    return {
      avatar_url: null,
      avatar_mime_type: null,
      avatar_storage_provider: null,
      avatar_storage_key: null,
      avatar_storage_name: null
    };
  }

  const stored = await storeUserAvatar({
    userId: input.userId,
    parsedAvatar: input.parsedAvatar,
    storageType: runtimeStorage.storageType,
    s3Config: runtimeStorage.s3Config
  });

  await cleanupUserAvatarReference({
    userId: input.userId,
    avatarUrl: input.existingUser.avatar_url,
    avatarStorageProvider: input.existingUser.avatar_storage_provider,
    avatarStorageKey: input.existingUser.avatar_storage_key,
    avatarStorageName: input.existingUser.avatar_storage_name,
    persistedS3Config
  });

  if (stored.storageProvider === 's3' && runtimeStorage.s3Config) {
    await cleanupStaleS3UserAvatars({ userId: input.userId, s3Config: runtimeStorage.s3Config, activeKey: stored.storageKey });
  }

  return {
    avatar_url: null,
    avatar_mime_type: stored.mimeType,
    avatar_storage_provider: stored.storageProvider,
    avatar_storage_key: stored.storageKey,
    avatar_storage_name: stored.storageName
  };
};

export const persistDriverAvatar = async (input: {
  userId: string;
  parsedAvatar: ParsedDriverAvatarDataUrl | null;
  existingUser: {
    driver_avatar_url: string | null;
    driver_avatar_storage_provider: 'data_dir' | 's3' | null;
    driver_avatar_storage_key: string | null;
    driver_avatar_storage_name: string | null;
  };
}) => {
  const runtimeStorage = await getStorageRuntimeConfig();
  const persistedS3Config = await getPersistedS3Config();

  if (!input.parsedAvatar) {
    await cleanupDriverAvatarReference({
      userId: input.userId,
      driverAvatarUrl: input.existingUser.driver_avatar_url,
      driverAvatarStorageProvider: input.existingUser.driver_avatar_storage_provider,
      driverAvatarStorageKey: input.existingUser.driver_avatar_storage_key,
      driverAvatarStorageName: input.existingUser.driver_avatar_storage_name,
      persistedS3Config
    });
    return {
      driver_avatar_url: null,
      driver_avatar_mime_type: null,
      driver_avatar_storage_provider: null,
      driver_avatar_storage_key: null,
      driver_avatar_storage_name: null
    };
  }

  const stored = await storeDriverAvatar({
    userId: input.userId,
    parsedAvatar: input.parsedAvatar,
    storageType: runtimeStorage.storageType,
    s3Config: runtimeStorage.s3Config
  });

  await cleanupDriverAvatarReference({
    userId: input.userId,
    driverAvatarUrl: input.existingUser.driver_avatar_url,
    driverAvatarStorageProvider: input.existingUser.driver_avatar_storage_provider,
    driverAvatarStorageKey: input.existingUser.driver_avatar_storage_key,
    driverAvatarStorageName: input.existingUser.driver_avatar_storage_name,
    persistedS3Config
  });

  if (stored.storageProvider === 's3' && runtimeStorage.s3Config) {
    await cleanupStaleS3DriverAvatars({ userId: input.userId, s3Config: runtimeStorage.s3Config, activeKey: stored.storageKey });
  }

  return {
    driver_avatar_url: null,
    driver_avatar_mime_type: stored.mimeType,
    driver_avatar_storage_provider: stored.storageProvider,
    driver_avatar_storage_key: stored.storageKey,
    driver_avatar_storage_name: stored.storageName
  };
};

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

const getEffectivePresenceStatus = (presenceStatus: PresenceStatus, isOnline: boolean): 'online' | 'idle' | 'dnd' | 'offline' => {
  if (!isOnline || presenceStatus === 'invisible') {
    return 'offline';
  }
  return presenceStatus;
};

const serializeUserPresenceForViewer = (
  user: { id: string; presence_status?: PresenceStatus | null },
  viewerUserId: string | undefined,
  onlineUserIds: Set<string>
) => ({
  presence_status: user.id === viewerUserId
    ? ((user.presence_status || 'online') as PresenceStatus)
    : getEffectivePresenceStatus(((user.presence_status || 'online') as PresenceStatus), onlineUserIds.has(user.id)),
  effective_presence_status: getEffectivePresenceStatus(((user.presence_status || 'online') as PresenceStatus), onlineUserIds.has(user.id))
});

export const serializeMemberForViewer = (
  member: any,
  viewerUserId: string | undefined,
  onlineUserIds: Set<string>
) => ({
  ...member,
  ...serializeUserPresenceForViewer(member, viewerUserId, onlineUserIds)
});

export const broadcastSerializedUserUpdate = async (user: any) => {
  const onlineUserIds = new Set(connectionManager.getOnlineUserIds());
  for (const connection of connectionManager.getClients()) {
    if (!connection.userId) {
      continue;
    }

    connection.ws.send(JSON.stringify({
      type: 'user_updated',
      payload: { user: serializeMemberForViewer(user, connection.userId, onlineUserIds) }
    }));
  }
};

export const buildPresenceUpdatePayload = async (targetUserId: string, viewerUserId?: string) => {
  const user = await getResolvedUser(targetUserId);
  if (!user) {
    return null;
  }

  const onlineUserIds = new Set(connectionManager.getOnlineUserIds());
  return {
    user: serializeMemberForViewer(user, viewerUserId, onlineUserIds)
  };
};

export const broadcastPresenceUpdate = async (targetUserId: string) => {
  // Clients would list a removed bot again, whose connection ends after it was removed.
  if ((await getUserById(targetUserId))?.role === 'system') return;
  for (const connection of connectionManager.getClients()) {
    if (!connection.userId) {
      continue;
    }

    const payload = await buildPresenceUpdatePayload(targetUserId, connection.userId);
    if (!payload) {
      continue;
    }

    connection.ws.send(JSON.stringify({
      type: 'user_presence_updated',
      payload
    }));
  }
};
