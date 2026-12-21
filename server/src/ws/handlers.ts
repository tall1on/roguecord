import { ClientConnection, connectionManager } from './connectionManager';
import { disconnectInbox, enableInbox, handleInbox, revokeInbox } from './inbox';
import { driveParticipants, validDriveId } from './drive';
import { handleDriveNavigation } from './driveNavigation';
import { abandonDriveRunsForChannel, broadcastActiveRuns, driveTracksStore, endDriveTrackRun, handleDriveTracks, observeDriveLocation } from './driveTracks';
import type { DriveTrackRun } from '../driveTracks';
import { trackRecordings } from './driveTrackRecordingsRuntime';
import {
  MAX_TRACK_RECORDING_SIZE_BYTES,
  TRACK_RECORDING_DURATION_SLACK_MS,
  TRACK_RECORDING_MAX_DURATION_MS,
  buildTrackRecordingClientUrl,
  buildTrackRecordingS3Key,
  deleteTrackRecording,
  getSafeLocalTrackRecordingPath,
  getTrackRecordingFileExtension,
  normalizeTrackRecordingMimeType
} from '../storage/trackRecordingStorage';
import { validHistory, validPublicKey, verifyAuthSignature, isMlDsaKey } from '../authKeys';
import {
  createUser,
  findPreviousIdentity,
  rotateUserKey,
  getUserByPublicKey,
  createCategory,
  deleteCategory,
  createChannel,
  getNextChannelPosition,
  deleteChannel,
  getChannelById,
  getCategories,
  getChannels,
  categoryHasChannels,
  reorderCategories,
  reorderChannels,
  getChannelMessages,
  createMessage,
  getUserById,
  getOrCreateSystemUser,
  updateUserRole,
  updateUserProfile,
  updateUserPresenceStatus,
  getUsers,
  hasAdminUser,
  getServer,
  createServer,
  updateServerSettings,
  updateUserLastIp,
  getMatchingActiveBan,
  deleteMessagesByUser,
  createModerationAction,
  createBanRule,
  getPendingModerationActions,
  markModerationActionEnforced,
  MessageDeleteMode,
  getChannelUnreadStatesForUser,
  markChannelReadUpToMessage,
  createFolderChannelFile,
  createMessageAttachment,
  getFolderChannelFiles,
  getFolderChannelFileById,
  deleteFolderChannelFileById,
  getServerStorageSettings,
  updateServerStorageSettings,
  updateServerStorageLastError,
  updateServerStorageMigrationState,
  updateFolderChannelFileStorage,
  getAllFolderChannelFiles,
  getAllMessageAttachments,
  getMessageAttachments,
  getMessageById,
  deleteMessageAttachmentById,
  deleteMessageById,
  toggleMessageReaction,
  getMessageReactionSummary,
  updateMessageAttachmentStorage,
  getServerRoles,
  getServerRoleById,
  createServerRole,
  updateServerRole,
  deleteServerRole,
  reorderServerRoles,
  getUserServerRoles,
  hydrateUserWithServerRoles,
  setUserServerRoles,
  userHasServerRoleKey,
  registerPersistedS3ConfigResolver
} from '../models';
import { getOrCreateRoom, getPeer, createWebRtcTransport, rooms } from '../mediasoup';
import type { Peer, Room } from '../mediasoup';
import { getClientIceConfig } from '../turn';
import { logVoiceCallEnded } from '../voice/callTimer';
import {
  buildVoiceRoomAnalytics,
  clearVoiceChannelStats,
  removeVoiceClientStats,
  storeVoiceClientStats
} from '../voiceAnalytics';
import {
  clampPreferredVideoLayers,
  computeRequiredSpatialLayers,
  getProducerSimulcastInfo,
  sanitizeSimulcastVideoInfo
} from '../videoLayers';

type MediaSource = 'mic' | 'screen' | 'screen-audio' | 'camera';

// Screen-share audio is a distinct track from the screen-share video so clients can consume,
// route and volume-control each independently. Legacy clients label screen audio as "screen";
// normalize those (and unknown/omitted sources) here so every consumer sees one stable value.
const normalizeMediaSource = (source: unknown, kind?: unknown): MediaSource => {
  if (source === 'screen' && kind === 'audio') return 'screen-audio';
  if (source === 'mic' || source === 'screen' || source === 'screen-audio' || source === 'camera') {
    return source;
  }
  return kind === 'audio' ? 'mic' : 'camera';
};

const closeRouterSafely = (room: Room) => {
  try {
    room.router.close();
  } catch (error) {
    console.warn('[WebRTC][server] Failed to close room router', { roomId: room.id, error });
  }
};

const isRoomPeerOwned = (room: Room, client: ClientConnection, peer: Peer): boolean => {
  if (!client.userId || client.ws.readyState !== 1) return false;
  if (rooms.get(room.id) !== room) return false;
  if (room.peers.get(client.userId) !== peer) return false;
  if (peer.ownerClient && peer.ownerClient !== client) return false;
  if (room.type === 'drive' && !driveParticipants.owns(room.id, client)) return false;
  return true;
};

const clientOwnsAnyRoom = (client: ClientConnection): boolean => {
  if (!client.userId) return false;
  for (const room of rooms.values()) {
    const peer = room.peers.get(client.userId);
    if (peer && (!peer.ownerClient || peer.ownerClient === client)) return true;
  }
  return false;
};

const pendingRoomJoins = new Map<string, number>();

const beginPendingRoomJoin = (channelId: string) => {
  pendingRoomJoins.set(channelId, (pendingRoomJoins.get(channelId) || 0) + 1);
};

const endPendingRoomJoin = (channelId: string) => {
  const next = (pendingRoomJoins.get(channelId) || 0) - 1;
  if (next > 0) pendingRoomJoins.set(channelId, next);
  else pendingRoomJoins.delete(channelId);
};

const getPendingRoomJoinCount = (channelId: string): number => pendingRoomJoins.get(channelId) || 0;

const cleanupRoomIfEmpty = (channelId: string, room: Room): boolean => {
  if (rooms.get(channelId) !== room) return false;
  if (room.peers.size !== 0 || getPendingRoomJoinCount(channelId) !== 0) return false;
  logVoiceCallEnded(channelId, room);
  closeRouterSafely(room);
  if (rooms.get(channelId) === room) rooms.delete(channelId);
  clearVoiceChannelStats(channelId);
  connectionManager.broadcastToAuthenticated({
    type: 'voice_call_ended',
    payload: { channel_id: channelId }
  });
  return true;
};
import crypto from 'node:crypto';
import { consumeAdminKey, setAdminKeyEnabled } from '../admin';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../db';
import {
  buildS3ManagedFilesPrefix,
  createPresignedReadUrlForS3,
  buildS3StorageKey,
  clearS3KeysByPrefix,
  deleteS3Keys,
  deleteFileFromS3,
  downloadFileFromS3,
  downloadFileFromS3ForMigration,
  isMissingS3ObjectError,
  listS3KeysByPrefix,
  type S3StorageConfig,
  uploadFileToS3,
  validateS3Configuration
} from '../storage/s3Storage';
import { withMessageEmbeds } from '../messages/embeds';
import {
  MAX_UPLOAD_CHUNK_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  abortPendingUpload,
  appendPendingUploadChunk,
  createPendingUpload,
  finalizePendingUpload,
  getPendingUpload,
  sanitizeUploadFileName
} from '../uploads';
import {
  buildUserAvatarClientUrl,
  cleanupStaleS3UserAvatars,
  cleanupUserAvatarReference,
  parseUserAvatarDataUrl,
  storeUserAvatar,
  type ParsedUserAvatarDataUrl
} from '../storage/userAvatarStorage';
import {
  buildDriverAvatarClientUrl,
  cleanupStaleS3DriverAvatars,
  cleanupDriverAvatarReference,
  parseDriverAvatarDataUrl,
  storeDriverAvatar,
  type ParsedDriverAvatarDataUrl
} from '../storage/driverAvatarStorage';
import {
  ADMIN_ROLE_KEY,
  ALL_USERS_ROLE_KEY,
  canGrantPermissions,
  canGrantRoles,
  canManageMemberWithRoles,
  canManageRole,
  getHighestRolePosition,
  parseServerPermissions,
  rolesIncludeAdmin,
  userHasPermission,
  type ServerPermission
} from '../permissions';

type StorageSettingsProvider = 'generic_s3' | 'cloudflare_r2';

type StorageSettingsInput = {
  enabled?: boolean;
  provider?: StorageSettingsProvider;
  providerUrl?: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKey?: string;
  secretKey?: string;
  prefix?: string;
};

const filesRootDir = path.join(dataDir, 'files');
const MAX_FOLDER_FILE_SIZE_BYTES = MAX_UPLOAD_FILE_SIZE_BYTES;
const MAX_SERVER_ICON_SIZE_BYTES = 2 * 1024 * 1024;
const MAX_USER_AVATAR_SIZE_BYTES = 10 * 1024 * 1024;
const MAX_DRIVER_AVATAR_SIZE_BYTES = 10 * 1024 * 1024;
const BLOCKED_FOLDER_UPLOAD_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx',
  'html', 'htm', 'php', 'phtml',
  'exe', 'dll', 'so', 'com', 'scr', 'msi',
  'py', 'pyw', 'python',
  'sh', 'bash', 'zsh',
  'bat', 'cmd',
  'ps1', 'psm1',
  'vbs', 'vbe', 'wsf', 'wsh',
  'jar', 'appimage'
]);

const ensureFilesRootDir = () => {
  if (!fs.existsSync(filesRootDir)) {
    fs.mkdirSync(filesRootDir, { recursive: true });
  }
};

const sanitizeServerIdForPath = (serverId: string) => (serverId || '').replace(/[^a-zA-Z0-9-]/g, '');

const getSafeServerIconPath = (serverId: string, storageName: string) => {
  const safeServerId = sanitizeServerIdForPath(serverId);
  const safeStorageName = path.basename(storageName || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  if (!safeServerId || !safeStorageName) {
    throw new Error('Invalid server icon path');
  }

  const serverIconsRootDir = path.resolve(dataDir, 'server-icons');
  const dir = path.resolve(serverIconsRootDir, safeServerId);
  const root = path.resolve(serverIconsRootDir);
  if (!dir.startsWith(root)) {
    throw new Error('Unsafe server icon directory');
  }

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const fullPath = path.resolve(dir, safeStorageName);
  if (!fullPath.startsWith(dir)) {
    throw new Error('Unsafe server icon file path');
  }

  return fullPath;
};

const parseServerIconDataUrl = (value: unknown): { buffer: Buffer; mimeType: string; extension: string } | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i);
  if (!match) return null;

  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1];
  const base64 = match[3] || '';
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) return null;
  return { buffer, mimeType, extension };
};

const buildServerIconPathForClient = (serverId: string, storageName: string) => {
  const safeServerId = sanitizeServerIdForPath(serverId);
  const safeStorageName = path.basename(storageName || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  return `/files/server-icons/${safeServerId}/${safeStorageName}`;
};

const buildServerIconStorageName = (extension: string) => {
  const safeExtension = (extension || '').trim().replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (!safeExtension) {
    throw new Error('Invalid icon extension');
  }
  return `icon.${safeExtension}`;
};

const normalizeRoleName = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 64);
};

const normalizeRoleColor = (value: unknown) => {
  if (value == null) return null;
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  if (!/^#([0-9a-fA-F]{6})$/.test(normalized)) return null;
  return normalized.toLowerCase();
};

const broadcastServerRoles = async (serverId: string) => {
  const roles = await getServerRoles(serverId);
  connectionManager.broadcastToAuthenticated({
    type: 'server_roles_updated',
    payload: { serverId, roles }
  });
};

const sendServerRoles = async (client: ClientConnection, serverId: string) => {
  const roles = await getServerRoles(serverId);
  client.ws.send(JSON.stringify({
    type: 'server_roles_list',
    payload: { serverId, roles }
  }));
};

const sanitizeUsernameForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 64);
};

const sanitizeStatusEmojiForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  return normalized.slice(0, 32);
};

const sanitizeStatusTextForProfile = (value: unknown) => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return normalized.slice(0, 128);
};

const buildS3ServerIconPrefix = (prefix: string | null | undefined, serverId: string) => {
  const marker = '__server_icon_marker__';
  const keyWithMarker = buildS3StorageKey(prefix, `server-icons/${serverId}`, marker);
  return keyWithMarker.slice(0, -marker.length);
};

const isSafeS3IconKeyForServer = (serverId: string, key: string) => {
  const trimmed = (key || '').trim();
  const safeServerId = sanitizeServerIdForPath(serverId);
  if (!trimmed || !safeServerId) {
    return false;
  }
  if (trimmed.includes('\\') || /[\u0000-\u001F]/.test(trimmed)) {
    return false;
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === '.' || segment === '..')) {
    return false;
  }

  const marker = `server-icons/${safeServerId}/`;
  return trimmed === `server-icons/${safeServerId}` || trimmed.includes(marker);
};

const parseSafeLocalServerIconStorageName = (serverId: string, iconPath: string): string | null => {
  const safeServerId = sanitizeServerIdForPath(serverId);
  if (!safeServerId) {
    return null;
  }

  const normalizedPath = (iconPath || '').trim();
  const supportedPrefixes = [
    `/files/server-icons/${safeServerId}/`,
    `/server-icons/${safeServerId}/`
  ];

  const matchingPrefix = supportedPrefixes.find((prefix) => normalizedPath.startsWith(prefix));
  if (!matchingPrefix) {
    return null;
  }

  const storageName = normalizedPath.slice(matchingPrefix.length).trim();
  if (!storageName || storageName.includes('/') || storageName.includes('\\')) {
    return null;
  }

  const safeStorageName = path.basename(storageName).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  if (!safeStorageName || safeStorageName !== storageName) {
    return null;
  }

  return safeStorageName;
};

const normalizePersistedServerIconPath = (serverId: string, iconPath: string | null | undefined): string | null => {
  const trimmed = (iconPath || '').trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('s3:')) {
    const key = trimmed.slice('s3:'.length).trim();
    return isSafeS3IconKeyForServer(serverId, key) ? `s3:${key}` : null;
  }

  const storageName = parseSafeLocalServerIconStorageName(serverId, trimmed);
  if (!storageName) {
    return null;
  }

  return buildServerIconPathForClient(serverId, storageName);
};

const cleanupServerIconReference = async (serverId: string, iconPath: string | null | undefined) => {
  const trimmed = (iconPath || '').trim();
  if (!trimmed) {
    return;
  }

  if (trimmed.startsWith('s3:')) {
    const key = trimmed.slice('s3:'.length).trim();
    if (!isSafeS3IconKeyForServer(serverId, key)) {
      console.warn('Skipping unsafe server icon S3 cleanup key', { serverId, key });
      return;
    }

    const persistedS3Config = await getPersistedS3Config();
    if (!persistedS3Config) {
      console.warn('Skipping server icon S3 cleanup because S3 config is unavailable', { serverId, key });
      return;
    }

    try {
      await deleteFileFromS3({ config: persistedS3Config, key });
    } catch (error) {
      console.warn('Failed cleaning up old server icon from S3', { serverId, key, error });
    }
    return;
  }

  const storageName = parseSafeLocalServerIconStorageName(serverId, trimmed);
  if (!storageName) {
    console.warn('Skipping unsafe server icon local cleanup path', { serverId, iconPath: trimmed });
    return;
  }

  try {
    const localIconPath = getSafeServerIconPath(serverId, storageName);
    if (!fs.existsSync(localIconPath)) {
      return;
    }
    fs.unlinkSync(localIconPath);
  } catch (error) {
    console.warn('Failed cleaning up old local server icon', { serverId, iconPath: trimmed, error });
  }
};

const cleanupStaleS3ServerIcons = async (input: {
  serverId: string;
  s3Config: S3StorageConfig;
  activeKey: string | null;
}) => {
  const serverIconPrefix = buildS3ServerIconPrefix(input.s3Config.prefix, input.serverId);
  const existingKeys = await listS3KeysByPrefix({
    config: input.s3Config,
    prefix: serverIconPrefix
  });

  for (const existingKey of existingKeys) {
    if (input.activeKey && existingKey === input.activeKey) {
      continue;
    }
    if (!isSafeS3IconKeyForServer(input.serverId, existingKey)) {
      continue;
    }

    const currentServer = await getServer();
    if (currentServer?.id === input.serverId && currentServer.iconPath === `s3:${existingKey}`) {
      continue;
    }

    await deleteFileFromS3({
      config: input.s3Config,
      key: existingKey
    });
  }
};

const cleanupStaleLocalServerIcons = (serverId: string, activeStorageName: string) => {
  const activePath = getSafeServerIconPath(serverId, activeStorageName);
  const iconDir = path.dirname(activePath);
  const files = fs.readdirSync(iconDir);
  for (const fileName of files) {
    const safeName = path.basename(fileName || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
    if (!safeName || safeName !== fileName || safeName === activeStorageName) {
      continue;
    }
    try {
      fs.unlinkSync(path.join(iconDir, safeName));
    } catch {
      // keep stale local icon when cleanup fails
    }
  }
};

const storeServerIcon = async (serverId: string, iconDataUrl: string): Promise<string> => {
  const parsed = parseServerIconDataUrl(iconDataUrl);
  if (!parsed) {
    throw new Error('Invalid icon data. Expected base64 data URL image.');
  }

  if (parsed.buffer.length > MAX_SERVER_ICON_SIZE_BYTES) {
    throw new Error('Server icon exceeds 2MB size limit.');
  }

  const runtimeStorage = await getStorageRuntimeConfig();
  const storageName = buildServerIconStorageName(parsed.extension);

  if (runtimeStorage.storageType === 's3') {
    if (!runtimeStorage.s3Config) {
      throw new Error('S3 storage is enabled but configuration is missing');
    }

    const key = buildS3StorageKey(runtimeStorage.s3Config.prefix, `server-icons/${serverId}`, storageName);
    await uploadFileToS3({
      config: runtimeStorage.s3Config,
      key,
      buffer: parsed.buffer,
      mimeType: parsed.mimeType
    });
    return `s3:${key}`;
  }

  const targetPath = getSafeServerIconPath(serverId, storageName);
  fs.writeFileSync(targetPath, parsed.buffer);
  cleanupStaleLocalServerIcons(serverId, storageName);
  return buildServerIconPathForClient(serverId, storageName);
};

const migrateServerIconToS3IfNeeded = async (input: {
  serverId: string;
  currentIconPath: string | null | undefined;
  s3Config: S3StorageConfig;
}): Promise<string | null> => {
  const normalizedIconPath = normalizePersistedServerIconPath(input.serverId, input.currentIconPath);
  if (!normalizedIconPath) {
    return null;
  }

  if (normalizedIconPath.startsWith('s3:')) {
    return normalizedIconPath;
  }

  const storageName = parseSafeLocalServerIconStorageName(input.serverId, normalizedIconPath);
  if (!storageName) {
    return normalizedIconPath;
  }

  const localPath = getSafeServerIconPath(input.serverId, storageName);
  if (!fs.existsSync(localPath)) {
    throw new Error('Missing local server icon source during S3 migration');
  }

  const key = buildS3StorageKey(input.s3Config.prefix, `server-icons/${input.serverId}`, storageName);
  const buffer = fs.readFileSync(localPath);
  await uploadFileToS3({
    config: input.s3Config,
    key,
    buffer,
    mimeType: null
  });

  return `s3:${key}`;
};

const sanitizeFileName = (name: string) => {
  const base = path.basename(name || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  return base || 'file';
};

const getNormalizedFileExtension = (name: string) => {
  const extension = path.extname(name || '');
  return extension.replace('.', '').trim().toLowerCase();
};

const getSafeChannelFilesDir = (channelId: string) => {
  ensureFilesRootDir();
  const safeChannelId = (channelId || '').replace(/[^a-zA-Z0-9-]/g, '');
  const dir = path.resolve(filesRootDir, safeChannelId);
  const root = path.resolve(filesRootDir);
  if (!dir.startsWith(root)) {
    throw new Error('Unsafe channel path');
  }
  return dir;
};

const ensureChannelFilesDir = (channelId: string) => {
  const dir = getSafeChannelFilesDir(channelId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

const buildStoredFileUrl = (storageProvider: 'data_dir' | 's3', channelId: string, storageName: string, storageKey: string | null) => {
  if (storageProvider === 's3' && storageKey) {
    return null;
  }
  return `/files/${encodeURIComponent(channelId)}/${encodeURIComponent(storageName)}`;
};

const buildAttachmentReadUrl = async (input: {
  storageProvider: 'data_dir' | 's3';
  channelId: string;
  storageName: string;
  storageKey: string | null;
  originalName: string;
  mimeType: string | null;
  persistedS3Config: S3StorageConfig | null;
}) => {
  if (input.storageProvider === 's3' && input.storageKey && input.persistedS3Config) {
    return createPresignedReadUrlForS3({
      config: input.persistedS3Config,
      key: input.storageKey,
      fileName: input.originalName,
      mimeType: input.mimeType
    });
  }

  return buildStoredFileUrl(input.storageProvider, input.channelId, input.storageName, input.storageKey);
};

const enrichMessageAttachmentsForClient = async <T extends { id: string; channel_id: string }>(messages: T[]) => {
  const persistedS3Config = await getPersistedS3Config();
  const attachmentMap = await getMessageAttachments(messages.map((message) => message.id));
  return Promise.all(messages.map(async (message) => ({
    ...message,
    attachments: await Promise.all((attachmentMap[message.id] || []).map(async (attachment) => ({
      ...attachment,
      url: await buildAttachmentReadUrl({
        storageProvider: attachment.storage_provider,
        channelId: message.channel_id,
        storageName: attachment.storage_name,
        storageKey: attachment.storage_key,
        originalName: attachment.original_name,
        mimeType: attachment.mime_type,
        persistedS3Config
      })
    }))),
    reply_to_message: (message as T & { reply_to_message?: any }).reply_to_message
      ? {
          ...(message as T & { reply_to_message: any }).reply_to_message,
          attachments: await Promise.all((((message as T & { reply_to_message: any }).reply_to_message.attachments) || []).map(async (attachment: any) => ({
            ...attachment,
            url: await buildAttachmentReadUrl({
              storageProvider: attachment.storage_provider,
              channelId: (message as T & { reply_to_message: any }).reply_to_message.channel_id,
              storageName: attachment.storage_name,
              storageKey: attachment.storage_key,
              originalName: attachment.original_name,
              mimeType: attachment.mime_type,
              persistedS3Config
            })
          })))
        }
      : null
  })));
};

const resolveSafeStoredFilePath = (channelId: string, storageName: string) => {
  const channelDir = getSafeChannelFilesDir(channelId);
  const safeStorageName = path.basename(storageName || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  if (!safeStorageName) {
    throw new Error('Invalid storage name');
  }
  const fullPath = path.resolve(channelDir, safeStorageName);
  if (!fullPath.startsWith(channelDir)) {
    throw new Error('Unsafe file path');
  }
  return fullPath;
};

const getActiveServerId = async () => {
  const server = await getServer();
  return server?.id || null;
};

const getResolvedUser = async (userId: string) => {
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

const persistUserAvatar = async (input: {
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

const persistDriverAvatar = async (input: {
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

type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

const VALID_PRESENCE_STATUSES = new Set<PresenceStatus>(['online', 'idle', 'dnd', 'invisible']);

const normalizePresenceStatus = (value: unknown): PresenceStatus | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!VALID_PRESENCE_STATUSES.has(normalized as PresenceStatus)) return null;
  return normalized as PresenceStatus;
};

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

const serializeMemberForViewer = (
  member: any,
  viewerUserId: string | undefined,
  onlineUserIds: Set<string>
) => ({
  ...member,
  ...serializeUserPresenceForViewer(member, viewerUserId, onlineUserIds)
});

const broadcastSerializedUserUpdate = async (user: any) => {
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

const buildPresenceUpdatePayload = async (targetUserId: string, viewerUserId?: string) => {
  const user = await getResolvedUser(targetUserId);
  if (!user) {
    return null;
  }

  const onlineUserIds = new Set(connectionManager.getOnlineUserIds());
  return {
    user: serializeMemberForViewer(user, viewerUserId, onlineUserIds)
  };
};

const broadcastPresenceUpdate = async (targetUserId: string) => {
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

const handleSetPresence = async (client: ClientConnection, payload: { status?: string }) => {
  if (!client.userId) return;

  const normalizedStatus = normalizePresenceStatus(payload?.status);
  if (!normalizedStatus) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid presence status' } }));
    return;
  }

  await updateUserPresenceStatus(client.userId, normalizedStatus);
  const responsePayload = await buildPresenceUpdatePayload(client.userId, client.userId);
  if (!responsePayload) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'presence_updated',
    payload: responsePayload
  }));

  await broadcastPresenceUpdate(client.userId);
  await broadcastSerializedUserUpdate(responsePayload.user);
};

const handleSetStatusProfile = async (
  client: ClientConnection,
  payload: { statusEmoji?: string | null; statusText?: string | null }
) => {
  if (!client.userId) return;

  const nextStatusEmoji = sanitizeStatusEmojiForProfile(payload?.statusEmoji);
  const nextStatusText = sanitizeStatusTextForProfile(payload?.statusText);

  await updateUserProfile({
    id: client.userId,
    status_emoji: nextStatusEmoji,
    status_text: nextStatusText
  });

  const responsePayload = await buildPresenceUpdatePayload(client.userId, client.userId);
  if (!responsePayload) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'status_profile_updated',
    payload: responsePayload
  }));

  for (const connection of connectionManager.getClients()) {
    if (!connection.userId || connection.userId === client.userId) {
      continue;
    }

    const viewerPayload = await buildPresenceUpdatePayload(client.userId, connection.userId);
    if (!viewerPayload) {
      continue;
    }

    connection.ws.send(JSON.stringify({
      type: 'status_profile_updated',
      payload: viewerPayload
    }));
  }
};

type ServerPermissionContext = {
  serverId: string;
  user: NonNullable<Awaited<ReturnType<typeof getUserById>>>;
  roles: Awaited<ReturnType<typeof getUserServerRoles>>;
};

const getPermissionContext = async (userId: string, requestedServerId?: string | null): Promise<ServerPermissionContext | null> => {
  const activeServerId = await getActiveServerId();
  const normalizedRequestedServerId = (requestedServerId || '').trim();
  const serverId = normalizedRequestedServerId || activeServerId;
  if (!serverId) return null;
  if (normalizedRequestedServerId && activeServerId && normalizedRequestedServerId !== activeServerId) return null;

  const user = await getUserById(userId);
  if (!user) return null;

  const roles = await getUserServerRoles(serverId, user.id, user.role);
  return { serverId, user, roles };
};

const hasResolvedPermission = async (userId: string, permission: ServerPermission, serverId?: string | null) => {
  const context = await getPermissionContext(userId, serverId);
  return context ? userHasPermission(context.roles, permission) : false;
};

const requireServerPermission = async (
  client: ClientConnection,
  permission: ServerPermission,
  errorMessage: string,
  serverId?: string | null
): Promise<ServerPermissionContext | null> => {
  if (!client.userId) return null;
  const context = await getPermissionContext(client.userId, serverId);
  if (!context || !userHasPermission(context.roles, permission)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: errorMessage } }));
    return null;
  }
  return context;
};

const normalizeRolePermissionsInput = (value: unknown): ServerPermission[] => parseServerPermissions(value);

const deleteStoredMessageAttachment = async (channelId: string, attachment: {
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  storage_name: string;
}) => {
  if (attachment.storage_provider === 's3') {
    const persistedS3Config = await getPersistedS3Config();
    if (persistedS3Config && attachment.storage_key) {
      await deleteFileFromS3({ config: persistedS3Config, key: attachment.storage_key });
    }
    return;
  }

  const fullPath = resolveSafeStoredFilePath(channelId, attachment.storage_name);
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
};

const sanitizeStoragePrefix = (prefix: string | null | undefined) => {
  const trimmed = (prefix || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : null;
};

const sanitizeS3Endpoint = (endpoint: string) => {
  const trimmed = (endpoint || '').trim();
  if (!trimmed) {
    throw new Error('S3 endpoint is required');
  }
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withProtocol);
  return parsed.origin;
};

const parseHetznerEndpointHost = (endpoint: string): { bucket: string; region: string } | null => {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    const labels = host.split('.').filter(Boolean);
    if (labels.length < 4) {
      return null;
    }

    const suffix = labels.slice(-2).join('.');
    if (suffix !== 'your-objectstorage.com') {
      return null;
    }

    const region = labels[labels.length - 3];
    const bucket = labels.slice(0, labels.length - 3).join('.');
    if (!region || !bucket) {
      return null;
    }

    return { bucket, region };
  } catch {
    return null;
  }
};

const normalizeS3Config = (input: {
  provider?: StorageSettingsProvider | null;
  providerUrl?: string | null;
  endpoint?: string | null;
  region?: string | null;
  bucket?: string | null;
  accessKey?: string | null;
  secretKey?: string | null;
  prefix?: string | null;
}): S3StorageConfig => {
  const provider = input.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3';
  const providerUrl = (input.providerUrl || '').trim();
  const rawEndpoint = (input.endpoint || '').trim();
  const endpoint = rawEndpoint ? sanitizeS3Endpoint(rawEndpoint) : '';
  const requestedRegion = (input.region || '').trim();
  const requestedBucket = (input.bucket || '').trim();
  const accessKey = (input.accessKey || '').trim();
  const secretKey = (input.secretKey || '').trim();

  if (provider === 'cloudflare_r2') {
    if (!providerUrl) {
      throw new Error('Cloudflare R2 URL is required');
    }

    return {
      provider,
      providerUrl,
      endpoint,
      region: requestedRegion,
      bucket: requestedBucket,
      accessKey,
      secretKey,
      prefix: sanitizeStoragePrefix(input.prefix)
    };
  }

  const parsedHetzner = parseHetznerEndpointHost(endpoint);
  const region = requestedRegion || parsedHetzner?.region || '';
  const bucket = requestedBucket || parsedHetzner?.bucket || '';

  if ((!requestedRegion || !requestedBucket) && !parsedHetzner) {
    throw new Error('Hetzner endpoint URL must match https://<bucket-name>.<location>.your-objectstorage.com');
  }

  if (parsedHetzner) {
    if (requestedRegion && requestedRegion !== parsedHetzner.region) {
      throw new Error('S3 region does not match endpoint URL location segment');
    }
    if (requestedBucket && requestedBucket !== parsedHetzner.bucket) {
      throw new Error('S3 bucket does not match endpoint URL bucket segment');
    }
  }

  if (!region) {
    throw new Error('S3 region is required');
  }
  if (!bucket) {
    throw new Error('S3 bucket is required');
  }
  if (!accessKey) {
    throw new Error('S3 access key is required');
  }
  if (!secretKey) {
    throw new Error('S3 secret key is required');
  }

  return {
    provider,
    providerUrl: null,
    endpoint,
    region,
    bucket,
    accessKey,
    secretKey,
    prefix: sanitizeStoragePrefix(input.prefix)
  };
};

const getPersistedS3Config = async (): Promise<S3StorageConfig | null> => {
  const settings = await getServerStorageSettings();
  if (!settings || !settings.s3) {
    return null;
  }

  try {
    return normalizeS3Config(settings.s3);
  } catch {
    return null;
  }
};

registerPersistedS3ConfigResolver(getPersistedS3Config);

const getStorageRuntimeConfig = async (): Promise<{ storageType: 'data_dir' | 's3'; s3Config: S3StorageConfig | null }> => {
  const settings = await getServerStorageSettings();
  if (!settings || settings.storageType !== 's3') {
    return { storageType: 'data_dir', s3Config: null };
  }

  if (!settings.s3) {
    throw new Error('S3 storage is enabled but configuration is missing');
  }

  return {
    storageType: 's3',
    s3Config: normalizeS3Config(settings.s3)
  };
};

const buildStorageSettingsBasePayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  storageType: settings?.storageType || 'data_dir',
  storageLastError: settings?.storageLastError || null,
  migration: {
    status: settings?.storageMigrationStatus || 'idle',
    target: settings?.storageMigrationTarget || null,
    total: settings?.storageMigrationTotal || 0,
    done: settings?.storageMigrationDone || 0,
    message: settings?.storageMigrationMessage || null,
    startedAt: settings?.storageMigrationStartedAt || null,
    updatedAt: settings?.storageMigrationUpdatedAt || null
  }
});

const buildAuthenticatedStorageSettingsPayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  ...buildStorageSettingsBasePayload(settings),
  s3: {
    provider: settings?.s3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
    providerUrl: '',
    endpoint: '',
    region: '',
    bucket: '',
    prefix: ''
  }
});

const buildAdminStorageSettingsPayload = (
  settings: Awaited<ReturnType<typeof getServerStorageSettings>>
) => ({
  ...buildStorageSettingsBasePayload(settings),
  s3: settings?.s3
    ? {
      provider: settings.s3.provider,
      providerUrl: settings.s3.providerUrl || '',
      endpoint: settings.s3.endpoint,
      region: settings.s3.region,
      bucket: settings.s3.bucket,
      prefix: settings.s3.prefix || '',
      hasAccessKey: Boolean(settings.s3.accessKey),
      hasSecretKey: Boolean(settings.s3.secretKey)
    }
    : {
      provider: 'generic_s3',
      providerUrl: '',
      endpoint: '',
      region: '',
      bucket: '',
      prefix: '',
      hasAccessKey: false,
      hasSecretKey: false
    }
});

const buildMergedS3ConfigFromInput = (
  currentS3: NonNullable<Awaited<ReturnType<typeof getServerStorageSettings>>>['s3'],
  storageInput: StorageSettingsInput
) => normalizeS3Config({
  provider: storageInput.provider || currentS3?.provider || 'generic_s3',
  providerUrl: storageInput.providerUrl || currentS3?.providerUrl || null,
  endpoint: storageInput.endpoint || currentS3?.endpoint || null,
  region: storageInput.region || currentS3?.region || null,
  bucket: storageInput.bucket || currentS3?.bucket || null,
  accessKey: storageInput.accessKey || currentS3?.accessKey || null,
  secretKey: storageInput.secretKey || currentS3?.secretKey || null,
  prefix: storageInput.prefix ?? currentS3?.prefix ?? null
});

type StorageMigrationTarget = 'data_dir' | 's3';

type StorageMigrationProgressState = {
  total: number;
  done: number;
  startedAt: string;
};

type ManagedStorageRecord = {
  kind: 'folder_file' | 'message_attachment';
  id: string;
  channelId: string;
  storageName: string;
  mimeType: string | null;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
  migratedToS3At: string | null;
};

type ManagedStorageMigrationResult = {
  progress: StorageMigrationProgressState;
  migratedRecordIds: string[];
};

type ManagedStorageMigrationCheckpoint = {
  record: ManagedStorageRecord;
  targetStorageKey: string | null;
};

const areS3ConfigsEquivalent = (left: S3StorageConfig, right: S3StorageConfig) => {
  return left.provider === right.provider
    && (left.providerUrl || '') === (right.providerUrl || '')
    && left.endpoint === right.endpoint
    && left.region === right.region
    && left.bucket === right.bucket
    && left.accessKey === right.accessKey
    && left.secretKey === right.secretKey
    && (left.prefix || '') === (right.prefix || '');
};

const broadcastServerStorageSettings = async () => {
  const settings = await getServerStorageSettings();
  const authenticatedConnections = Array.from(connectionManager.getClients()).filter((connection) => Boolean(connection.userId));

  for (const connection of authenticatedConnections) {
    connection.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: buildAuthenticatedStorageSettingsPayload(settings)
    }));
  }
};

const broadcastServerStorageMigrationProgress = async () => {
  const settings = await getServerStorageSettings();
  const authenticatedConnections = Array.from(connectionManager.getClients()).filter((connection) => Boolean(connection.userId));

  for (const connection of authenticatedConnections) {
    connection.ws.send(JSON.stringify({
      type: 'server_storage_migration_progress',
      payload: buildAuthenticatedStorageSettingsPayload(settings)
    }));
  }
};

const persistMigrationProgress = async (
  serverId: string,
  target: StorageMigrationTarget,
  progress: StorageMigrationProgressState,
  message: string | null,
  status: 'running' | 'failed' | 'idle' = 'running'
) => {
  await updateServerStorageMigrationState({
    serverId,
    status,
    target: status === 'idle' ? null : target,
    total: progress.total,
    done: progress.done,
    message,
    startedAt: status === 'idle' ? null : progress.startedAt
  });
  await broadcastServerStorageMigrationProgress();
  await broadcastServerStorageSettings();
};

const incrementMigrationProgress = async (
  serverId: string,
  target: StorageMigrationTarget,
  progress: StorageMigrationProgressState
) => {
  progress.done += 1;
  await persistMigrationProgress(serverId, target, progress, null, 'running');
};

const mapFolderFileToManagedRecord = (file: Awaited<ReturnType<typeof getAllFolderChannelFiles>>[number]): ManagedStorageRecord => ({
  kind: 'folder_file',
  id: file.id,
  channelId: file.channel_id,
  storageName: file.storage_name,
  mimeType: file.mime_type || null,
  storageProvider: file.storage_provider,
  storageKey: file.storage_key,
  migratedToS3At: file.migrated_to_s3_at || null
});

const mapAttachmentToManagedRecord = (attachment: Awaited<ReturnType<typeof getAllMessageAttachments>>[number]): ManagedStorageRecord => ({
  kind: 'message_attachment',
  id: attachment.id,
  channelId: attachment.channel_id,
  storageName: attachment.storage_name,
  mimeType: attachment.mime_type || null,
  storageProvider: attachment.storage_provider,
  storageKey: attachment.storage_key,
  migratedToS3At: null
});

const updateManagedStorageRecord = async (record: ManagedStorageRecord) => {
  if (record.kind === 'folder_file') {
    await updateFolderChannelFileStorage({
      fileId: record.id,
      storageProvider: record.storageProvider,
      storageKey: record.storageKey,
      migratedToS3At: record.migratedToS3At
    });
    return;
  }

  await updateMessageAttachmentStorage({
    attachmentId: record.id,
    storageProvider: record.storageProvider,
    storageKey: record.storageKey
  });
};

const listManagedStorageRecords = async (): Promise<ManagedStorageRecord[]> => {
  const folderFiles = await getAllFolderChannelFiles();
  const attachments = await getAllMessageAttachments();
  return [
    ...folderFiles.map(mapFolderFileToManagedRecord),
    ...attachments.map(mapAttachmentToManagedRecord)
  ];
};

const clearManagedLocalFilesArea = () => {
  ensureFilesRootDir();
  if (!fs.existsSync(filesRootDir)) {
    return;
  }

  for (const entry of fs.readdirSync(filesRootDir, { withFileTypes: true })) {
    const fullPath = path.join(filesRootDir, entry.name);
    fs.rmSync(fullPath, { recursive: true, force: true });
  }
};

const clearManagedS3FilesArea = async (s3Config: S3StorageConfig) => {
  return clearS3KeysByPrefix({
    config: s3Config,
    prefix: buildS3ManagedFilesPrefix(s3Config.prefix)
  });
};

const rollbackManagedStorageMigration = async (input: {
  target: StorageMigrationTarget;
  s3Config: S3StorageConfig;
  checkpoints: ManagedStorageMigrationCheckpoint[];
  clearedTargetS3Keys: string[];
}) => {
  if (input.target === 'data_dir') {
    clearManagedLocalFilesArea();
  }

  for (let index = input.checkpoints.length - 1; index >= 0; index -= 1) {
    const checkpoint = input.checkpoints[index];
    const previous = checkpoint.record;
    const localPath = resolveSafeStoredFilePath(previous.channelId, previous.storageName);

    if (input.target === 's3') {
      if (checkpoint.targetStorageKey) {
        try {
          const buffer = await downloadFileFromS3({ config: input.s3Config, key: checkpoint.targetStorageKey });
          ensureChannelFilesDir(previous.channelId);
          fs.writeFileSync(localPath, buffer);
        } finally {
          await deleteS3Keys({ config: input.s3Config, keys: [checkpoint.targetStorageKey] });
        }
      }
      await updateManagedStorageRecord(previous);
      continue;
    }

    if (!previous.storageKey) {
      throw new Error(`Rollback missing original S3 key for ${previous.kind} ${previous.id}`);
    }

    if (!fs.existsSync(localPath)) {
      throw new Error(`Rollback missing staged local file for ${previous.kind} ${previous.id}`);
    }

    const buffer = fs.readFileSync(localPath);
    await uploadFileToS3({
      config: input.s3Config,
      key: previous.storageKey,
      buffer,
      mimeType: previous.mimeType
    });
    fs.unlinkSync(localPath);
    await updateManagedStorageRecord(previous);
  }

  if (input.target === 's3' && input.clearedTargetS3Keys.length > 0) {
    const recordsByKey = new Map<string, ManagedStorageRecord>();
    for (const checkpoint of input.checkpoints) {
      if (checkpoint.targetStorageKey) {
        recordsByKey.set(checkpoint.targetStorageKey, checkpoint.record);
      }
    }

    for (const key of input.clearedTargetS3Keys) {
      const originalRecord = recordsByKey.get(key);
      if (!originalRecord) {
        continue;
      }

      const localPath = resolveSafeStoredFilePath(originalRecord.channelId, originalRecord.storageName);
      if (!fs.existsSync(localPath)) {
        continue;
      }

      const buffer = fs.readFileSync(localPath);
      await uploadFileToS3({
        config: input.s3Config,
        key,
        buffer,
        mimeType: originalRecord.mimeType
      });
    }
  }
};

const migrateManagedStorageRecord = async (input: {
  record: ManagedStorageRecord;
  target: StorageMigrationTarget;
  sourceS3Config: S3StorageConfig | null;
  targetS3Config: S3StorageConfig | null;
}): Promise<ManagedStorageMigrationCheckpoint | null> => {
  const { record, target, sourceS3Config, targetS3Config } = input;
  const markManagedS3RecordAsOrphaned = async () => {
    console.warn('[STORAGE MIGRATION] Managed S3 record source object missing; marking record as migrated without file copy', {
      kind: record.kind,
      id: record.id,
      key: record.storageKey,
      target
    });
    await updateManagedStorageRecord({
      ...record,
      storageProvider: target === 's3' ? 's3' : 'data_dir',
      storageKey: null,
      migratedToS3At: target === 's3'
        ? (record.kind === 'folder_file' ? new Date().toISOString() : record.migratedToS3At)
        : (record.kind === 'folder_file' ? null : record.migratedToS3At)
    });
  };

  if (target === 's3') {
    if (!targetS3Config) {
      throw new Error('Missing target S3 configuration for storage migration');
    }

    if (record.storageProvider === 's3' && record.storageKey) {
      if (sourceS3Config && areS3ConfigsEquivalent(sourceS3Config, targetS3Config)) {
        return null;
      }

      if (!sourceS3Config) {
        throw new Error(`Missing source S3 configuration for ${record.kind} ${record.id}`);
      }

      let buffer: Buffer;
      try {
        ({ buffer } = await downloadFileFromS3ForMigration({ config: sourceS3Config, key: record.storageKey }));
      } catch (error) {
        if (!isMissingS3ObjectError(error)) {
          throw error;
        }
        await markManagedS3RecordAsOrphaned();
        return {
          record,
          targetStorageKey: null
        };
      }
      const targetStorageKey = buildS3StorageKey(targetS3Config.prefix, record.channelId, record.storageName);
      await uploadFileToS3({
        config: targetS3Config,
        key: targetStorageKey,
        buffer,
        mimeType: record.mimeType
      });

      await updateManagedStorageRecord({
        ...record,
        storageProvider: 's3',
        storageKey: targetStorageKey,
        migratedToS3At: record.kind === 'folder_file' ? new Date().toISOString() : record.migratedToS3At
      });

      return {
        record,
        targetStorageKey
      };
    }

    const sourcePath = resolveSafeStoredFilePath(record.channelId, record.storageName);
    if (!fs.existsSync(sourcePath)) {
      await markManagedS3RecordAsOrphaned();
      return {
        record,
        targetStorageKey: null
      };
    }

    const buffer = fs.readFileSync(sourcePath);
    const targetStorageKey = buildS3StorageKey(targetS3Config.prefix, record.channelId, record.storageName);
    await uploadFileToS3({
      config: targetS3Config,
      key: targetStorageKey,
      buffer,
      mimeType: record.mimeType
    });

    await updateManagedStorageRecord({
      ...record,
      storageProvider: 's3',
      storageKey: targetStorageKey,
      migratedToS3At: record.kind === 'folder_file' ? new Date().toISOString() : record.migratedToS3At
    });

    return {
      record,
      targetStorageKey
    };
  }

  if (record.storageProvider === 'data_dir') {
    return null;
  }
  if (!record.storageKey) {
    console.warn('[STORAGE MIGRATION] Managed S3 record storage key missing; skipping record', {
      kind: record.kind,
      id: record.id,
      target
    });
    await markManagedS3RecordAsOrphaned();
    return {
      record,
      targetStorageKey: null
    };
  }
  if (!sourceS3Config) {
    throw new Error(`Missing source S3 configuration for ${record.kind} ${record.id}`);
  }

  const targetPath = resolveSafeStoredFilePath(record.channelId, record.storageName);
  ensureChannelFilesDir(record.channelId);
  let buffer: Buffer;
  try {
    ({ buffer } = await downloadFileFromS3ForMigration({ config: sourceS3Config, key: record.storageKey }));
  } catch (error) {
    if (!isMissingS3ObjectError(error)) {
      throw error;
    }
    await markManagedS3RecordAsOrphaned();
    return {
      record,
      targetStorageKey: null
    };
  }
  fs.writeFileSync(targetPath, buffer);
  await updateManagedStorageRecord({
    ...record,
    storageProvider: 'data_dir',
    storageKey: null,
    migratedToS3At: record.kind === 'folder_file' ? null : record.migratedToS3At
  });

  return {
    record,
    targetStorageKey: null
  };
};

const migrateFolderFileToS3 = async (file: Awaited<ReturnType<typeof getAllFolderChannelFiles>>[number], s3Config: S3StorageConfig) => {
  if (file.storage_provider === 's3' && file.storage_key) {
    return false;
  }

  const sourcePath = resolveSafeStoredFilePath(file.channel_id, file.storage_name);
  if (!fs.existsSync(sourcePath)) {
    console.warn('[STORAGE MIGRATION] Local folder file source missing; skipping record', {
      fileId: file.id,
      channelId: file.channel_id,
      storageName: file.storage_name
    });
    return false;
  }

  const buffer = fs.readFileSync(sourcePath);
  const storageKey = buildS3StorageKey(s3Config.prefix, file.channel_id, file.storage_name);
  await uploadFileToS3({
    config: s3Config,
    key: storageKey,
    buffer,
    mimeType: file.mime_type
  });
  await updateFolderChannelFileStorage({
    fileId: file.id,
    storageProvider: 's3',
    storageKey,
    migratedToS3At: new Date().toISOString()
  });
  try {
    fs.unlinkSync(sourcePath);
  } catch {
    // keep source file when cleanup fails
  }
  return true;
};

const migrateFolderFileToDataDir = async (file: Awaited<ReturnType<typeof getAllFolderChannelFiles>>[number], s3Config: S3StorageConfig) => {
  if (file.storage_provider === 'data_dir') {
    return false;
  }
  if (!file.storage_key) {
    throw new Error(`Missing S3 storage key for folder file ${file.id}`);
  }

  const targetPath = resolveSafeStoredFilePath(file.channel_id, file.storage_name);
  ensureChannelFilesDir(file.channel_id);
  let buffer: Buffer;
  try {
    buffer = await downloadFileFromS3({ config: s3Config, key: file.storage_key });
  } catch (error) {
    if (!isMissingS3ObjectError(error)) {
      throw error;
    }
    console.warn('[STORAGE MIGRATION] S3 folder file source missing; skipping record', {
      fileId: file.id,
      channelId: file.channel_id,
      storageKey: file.storage_key
    });
    return false;
  }
  fs.writeFileSync(targetPath, buffer);
  await updateFolderChannelFileStorage({
    fileId: file.id,
    storageProvider: 'data_dir',
    storageKey: null,
    migratedToS3At: null
  });
  try {
    await deleteFileFromS3({ config: s3Config, key: file.storage_key });
  } catch {
    // keep source object when cleanup fails
  }
  return true;
};

const migrateMessageAttachmentToS3 = async (attachment: Awaited<ReturnType<typeof getAllMessageAttachments>>[number], s3Config: S3StorageConfig) => {
  if (attachment.storage_provider === 's3' && attachment.storage_key) {
    return false;
  }

  const sourcePath = resolveSafeStoredFilePath(attachment.channel_id, attachment.storage_name);
  if (!fs.existsSync(sourcePath)) {
    console.warn('[STORAGE MIGRATION] Local message attachment source missing; skipping record', {
      attachmentId: attachment.id,
      channelId: attachment.channel_id,
      storageName: attachment.storage_name
    });
    return false;
  }

  const buffer = fs.readFileSync(sourcePath);
  const storageKey = buildS3StorageKey(s3Config.prefix, attachment.channel_id, attachment.storage_name);
  await uploadFileToS3({
    config: s3Config,
    key: storageKey,
    buffer,
    mimeType: attachment.mime_type
  });
  await updateMessageAttachmentStorage({
    attachmentId: attachment.id,
    storageProvider: 's3',
    storageKey
  });
  try {
    fs.unlinkSync(sourcePath);
  } catch {
    // keep source file when cleanup fails
  }
  return true;
};

const migrateMessageAttachmentToDataDir = async (attachment: Awaited<ReturnType<typeof getAllMessageAttachments>>[number], s3Config: S3StorageConfig) => {
  if (attachment.storage_provider === 'data_dir') {
    return false;
  }
  if (!attachment.storage_key) {
    throw new Error(`Missing S3 storage key for message attachment ${attachment.id}`);
  }

  const targetPath = resolveSafeStoredFilePath(attachment.channel_id, attachment.storage_name);
  ensureChannelFilesDir(attachment.channel_id);
  let buffer: Buffer;
  try {
    buffer = await downloadFileFromS3({ config: s3Config, key: attachment.storage_key });
  } catch (error) {
    if (!isMissingS3ObjectError(error)) {
      throw error;
    }
    console.warn('[STORAGE MIGRATION] S3 message attachment source missing; skipping record', {
      attachmentId: attachment.id,
      channelId: attachment.channel_id,
      storageKey: attachment.storage_key
    });
    return false;
  }
  fs.writeFileSync(targetPath, buffer);
  await updateMessageAttachmentStorage({
    attachmentId: attachment.id,
    storageProvider: 'data_dir',
    storageKey: null
  });
  try {
    await deleteFileFromS3({ config: s3Config, key: attachment.storage_key });
  } catch {
    // keep source object when cleanup fails
  }
  return true;
};

const runStorageMigration = async (input: {
  serverId: string;
  target: StorageMigrationTarget;
  sourceS3Config: S3StorageConfig | null;
  targetS3Config: S3StorageConfig | null;
}): Promise<ManagedStorageMigrationResult> => {
  const startedAt = new Date().toISOString();
  const records = await listManagedStorageRecords();
  const progress: StorageMigrationProgressState = {
    total: records.length,
    done: 0,
    startedAt
  };
  const checkpoints: ManagedStorageMigrationCheckpoint[] = [];
  let clearedTargetS3Keys: string[] = [];

  await persistMigrationProgress(input.serverId, input.target, progress, null, 'running');

  if (input.target === 's3') {
    if (!input.targetS3Config) {
      throw new Error('Missing target S3 configuration for storage migration');
    }
    if (!input.sourceS3Config) {
      clearedTargetS3Keys = await clearManagedS3FilesArea(input.targetS3Config);
    }
  } else {
    clearManagedLocalFilesArea();
  }

  try {
    for (const record of records) {
      const checkpoint = await migrateManagedStorageRecord({
        record,
        target: input.target,
        sourceS3Config: input.sourceS3Config,
        targetS3Config: input.targetS3Config
      });
      if (checkpoint) {
        checkpoints.push(checkpoint);
      }
      await incrementMigrationProgress(input.serverId, input.target, progress);
    }
  } catch (error) {
    await rollbackManagedStorageMigration({
      target: input.target,
      s3Config: input.target === 's3'
        ? input.targetS3Config as S3StorageConfig
        : input.sourceS3Config as S3StorageConfig,
      checkpoints,
      clearedTargetS3Keys
    });
    throw error;
  }

  if (input.target === 's3') {
    clearManagedLocalFilesArea();
  } else {
    const migratedSourceKeys = checkpoints
      .map((checkpoint) => checkpoint.record.storageKey)
      .filter((key): key is string => Boolean(key));
    await deleteS3Keys({
      config: input.sourceS3Config as S3StorageConfig,
      keys: migratedSourceKeys
    });
  }

  return {
    progress,
    migratedRecordIds: checkpoints.map((checkpoint) => checkpoint.record.id)
  };
};

export const handleMessage = async (client: ClientConnection, messageStr: string) => {
  let requestId: string | undefined;
  let messageType: string | undefined;
  try {
    const message = JSON.parse(messageStr);
    const { type, payload } = message;
    if (typeof type === 'string' && type.startsWith('dm:')) return await handleInbox(client, type, payload);
    messageType = type;
    requestId = typeof payload?.request_id === 'string' ? payload.request_id : undefined;
    const ownsDriveChannels = driveParticipants.channelsFor(client).length > 0;
    if ((type === 'auth:request' || type === 'auth:response')
      && (ownsDriveChannels || clientOwnsAnyRoom(client))) {
      client.ws.send(JSON.stringify({
        type: 'error',
        payload: {
          message: ownsDriveChannels
            ? 'Leave drive channels before changing identity'
            : 'Leave voice channels before changing identity'
        }
      }));
      return;
    }

    if (['create_webrtc_transport', 'connect_webrtc_transport', 'media_offer', 'media_subscription', 'produce', 'close_producer', 'consume', 'close_consumer', 'pause_consumer', 'resume_consumer', 'set_preferred_layers', 'update_producer_simulcast', 'get_producers'].includes(type)) {
      const channelId = payload?.channel_id;
      const room = rooms.get(channelId);
      const channel = !room?.type && typeof channelId === 'string' ? await getChannelById(channelId) : undefined;
      const isDrive = room?.type === 'drive' || channel?.type === 'drive';
      if (isDrive || room || channel?.type === 'voice') {
        const userId = client.userId;
        const peer = userId ? room?.peers.get(userId) : undefined;
        const active = !!userId
          && client.ws.readyState === 1
          && !!room
          && !!peer
          && (!peer.ownerClient || peer.ownerClient === client)
          && (!isDrive || (typeof channelId === 'string' && driveParticipants.owns(channelId, client)));
        if (!active) {
          const message = isDrive ? 'Join the drive channel before media signaling' : 'Join the voice channel before media signaling';
          if (type === 'produce' || type === 'consume') {
            client.ws.send(JSON.stringify({
              type: 'webrtc_error',
              payload: {
                channel_id: channelId ?? null,
                stage: type === 'consume' ? 'consume' : 'produce',
                producer_id: payload?.producer_id ?? null,
                source: payload?.source ?? null,
                kind: payload?.kind ?? null,
                request_id: payload?.request_id ?? null,
                message
              }
            }));
            if (isDrive) {
              client.ws.send(JSON.stringify({
                type: 'error',
                payload: { message, request_id: requestId || null }
              }));
            }
          } else {
            client.ws.send(JSON.stringify({
              type: 'error',
              payload: {
                message,
                request_id: requestId || null
              }
            }));
          }
          return;
        }
        if (isDrive && type === 'produce') {
          const requestedSource = normalizeMediaSource(payload?.source, payload?.kind);
          if (requestedSource === 'screen' || requestedSource === 'screen-audio') {
            const message = 'Screen sharing is not allowed in drive channels';
            client.ws.send(JSON.stringify({
              type: 'webrtc_error',
              payload: {
                channel_id: channelId ?? null,
                stage: 'produce',
                producer_id: payload?.producer_id ?? null,
                source: payload?.source ?? null,
                kind: payload?.kind ?? null,
                request_id: payload?.request_id ?? null,
                message
              }
            }));
            client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId || null } }));
            return;
          }
        }
      }
    }

    switch (type) {
      case 'drive_search_destinations':
      case 'drive_get_route':
        await handleDriveNavigation(client, type, payload);
        break;
      case 'drive_track_leaderboard':
      case 'drive_tracks_list':
      case 'drive_track_create':
      case 'drive_track_update':
      case 'drive_track_delete':
      case 'drive_track_vote':
        await handleDriveTracks(client, type, payload);
        break;
      case 'drive_set_destination': {
        const identifiers = {
          request_id: validDriveId(payload?.request_id) ? payload.request_id : null,
          channel_id: validDriveId(payload?.channel_id) ? payload.channel_id : null
        };
        let result: Record<string, unknown>;
        try {
          if (!identifiers.request_id || !identifiers.channel_id) throw new Error('Invalid request identifiers');
          const room = rooms.get(identifiers.channel_id);
          const peer = client.userId && room ? room.peers.get(client.userId) : undefined;
          if (!client.userId || room?.type !== 'drive' || !peer || !isRoomPeerOwned(room, client, peer)
            || !driveParticipants.owns(identifiers.channel_id, client)) throw new Error('Join the drive channel before selecting a destination');
          result = { destination: driveParticipants.setDestination(identifiers.channel_id, client, payload.destination) };
        } catch (error) {
          result = { error: error instanceof Error ? error.message : 'Drive destination could not be set. Please try again' };
        }
        if (client.ws.readyState === 1) client.ws.send(JSON.stringify({ type: 'drive_destination_set', payload: { ...identifiers, ...result } }));
        break;
      }
      case 'auth:request':
      case 'auth:response':
        if (client.authBusy) return authError(client);
        client.authBusy = true;
        try {
          if (type === 'auth:request') await handleAuthRequest(client, payload);
          else await handleAuthResponse(client, payload);
        } finally {
          client.authBusy = false;
        }
        break;
      case 'get_channels':
        await handleGetChannels(client);
        break;
      case 'create_channel':
        await handleCreateChannel(client, payload);
        break;
      case 'create_category':
        await handleCreateCategory(client, payload);
        break;
      case 'reorder_channels':
        await handleReorderChannels(client, payload);
        break;
      case 'reorder_categories':
        await handleReorderCategories(client, payload);
        break;
      case 'delete_category':
        await handleDeleteCategory(client, payload);
        break;
      case 'delete_uncategorized_category':
        await handleDeleteUncategorizedCategory(client);
        break;
      case 'delete_channel':
        await handleDeleteChannel(client, payload);
        break;
      case 'get_messages':
        await handleGetMessages(client, payload);
        break;
      case 'mark_channel_read':
        await handleMarkChannelRead(client, payload);
        break;
      case 'send_message':
        await handleSendMessage(client, payload);
        break;
      case 'begin_file_upload':
        await handleBeginFileUpload(client, payload);
        break;
      case 'upload_file_chunk':
        await handleUploadFileChunk(client, payload);
        break;
      case 'complete_file_upload':
        await handleCompleteFileUpload(client, payload);
        break;
      case 'abort_file_upload':
        await handleAbortFileUpload(client, payload);
        break;
      case 'drive_recording_begin':
        await handleDriveRecordingBegin(client, payload);
        break;
      case 'drive_recording_chunk':
        await handleDriveRecordingChunk(client, payload);
        break;
      case 'drive_recording_complete':
        await handleDriveRecordingComplete(client, payload);
        break;
      case 'drive_recording_abort':
        await handleDriveRecordingAbort(client, payload);
        break;
      case 'drive_recording_url':
        await handleDriveRecordingUrl(client, payload);
        break;
      case 'drive_recording_status':
        await handleDriveRecordingStatus(client, payload);
        break;
      case 'delete_message':
        await handleDeleteMessage(client, payload);
        break;
      case 'toggle_message_reaction':
        await handleToggleMessageReaction(client, payload);
        break;
      case 'folder_list_files':
        await handleFolderListFiles(client, payload);
        break;
      case 'folder_upload_file':
        await handleFolderUploadFile(client, payload);
        break;
      case 'folder_download_file':
        await handleFolderDownloadFile(client, payload);
        break;
      case 'folder_delete_file':
        await handleFolderDeleteFile(client, payload);
        break;
      case 'set_status_profile':
        await handleSetStatusProfile(client, payload);
        break;
      case 'join_voice_channel':
        await handleJoinVoiceChannel(client, payload);
        break;
      case 'drive_location_update': {
        const driveRoom = rooms.get(payload?.channel_id);
        const drivePeer = client.userId && driveRoom ? driveRoom.peers.get(client.userId) : undefined;
        if (!client.userId || driveRoom?.type !== 'drive' || !drivePeer || !isRoomPeerOwned(driveRoom, client, drivePeer)) {
          client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Join the drive channel before sharing location' } }));
          break;
        }
        {
          const location = driveParticipants.update(payload?.channel_id, client, payload?.location);
          if (location) {
            // Track timing is best-effort; a timing failure must never drop a GPS update.
            const changedRuns = await observeDriveLocation(payload.channel_id, client.userId, {
              latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy, speed: location.speed
            }).catch<DriveTrackRun[]>(() => []);
            // autoTrack only returns *changed* runs, so merge the full active set or an ordinary
            // GPS tick would look like the run had ended and stop the recording.
            const activeRuns = await driveTracksStore.getActiveRuns(payload.channel_id, client.userId).catch<DriveTrackRun[]>(() => []);
            trackRecordings.sync(payload.channel_id, client.userId, [...changedRuns, ...activeRuns]);
          }
        }
        break;
      }
      case 'media_offer':
      case 'media_subscription':
        await handleMediaInterest(client, type, payload);
        break;
      case 'create_webrtc_transport':
        await handleCreateWebRtcTransport(client, payload);
        break;
      case 'connect_webrtc_transport':
        await handleConnectWebRtcTransport(client, payload);
        break;
      case 'produce':
        await handleProduce(client, payload);
        break;
      case 'close_producer':
        await handleCloseProducer(client, payload);
        break;
      case 'consume':
        await handleConsume(client, payload);
        break;
      case 'close_consumer':
        handleCloseConsumer(client, payload);
        break;
      case 'pause_consumer':
        await handlePauseConsumer(client, payload);
        break;
      case 'resume_consumer':
        await handleResumeConsumer(client, payload);
        break;
      case 'set_preferred_layers':
        await handleSetPreferredLayers(client, payload);
        break;
      case 'update_producer_simulcast':
        handleUpdateProducerSimulcast(client, payload);
        break;
      case 'leave_voice_channel':
        await handleLeaveVoiceChannel(client, payload);
        break;
      case 'get_producers':
        await handleGetProducers(client, payload);
        break;
      case 'voice_client_stats':
        handleVoiceClientStats(client, payload);
        break;
      case 'get_voice_room_analytics':
        await handleGetVoiceRoomAnalytics(client, payload);
        break;
      case 'submit_admin_key':
        await handleSubmitAdminKey(client, payload);
        break;
      case 'update_server_settings':
        await handleUpdateServerSettings(client, payload);
        break;
      case 'get_server_roles':
        await handleGetServerRoles(client, payload);
        break;
      case 'create_server_role':
        await handleCreateServerRole(client, payload);
        break;
      case 'update_server_role':
        await handleUpdateServerRole(client, payload);
        break;
      case 'delete_server_role':
        await handleDeleteServerRole(client, payload);
        break;
      case 'reorder_server_roles':
        await handleReorderServerRoles(client, payload);
        break;
      case 'set_presence':
        await handleSetPresence(client, payload);
        break;
      case 'set_status_profile':
        await handleSetStatusProfile(client, payload);
        break;
      case 'assign_member_roles':
        await handleAssignMemberRoles(client, payload);
        break;
      case 'get_server_storage_settings':
        await handleGetServerStorageSettings(client);
        break;
      case 'get_server':
        await handleGetServer(client);
        break;
      case 'test_server_storage_s3':
        await handleTestServerStorageS3(client, payload);
        break;
      case 'voice_state_update':
        await handleVoiceStateUpdate(client, payload);
        break;
      case 'CREATE_SERVER':
        await handleCreateServer(client, payload);
        break;
      case 'UPDATE_SERVER_SETTINGS':
        await handleUpdateServerSettingsUppercase(client, payload);
        break;
      case 'JOIN_SERVER':
        await handleJoinServer(client, payload);
        break;
      case 'kick_member':
        await handleKickMember(client, payload);
        break;
      case 'ban_member':
        await handleBanMember(client, payload);
        break;
      case 'ping':
        client.ws.send(JSON.stringify({ type: 'pong', payload: {} }));
        break;
      default:
        console.warn(`Unknown message type: ${type}`);
    }
  } catch (error) {
    // JSON parse errors can include the original input, including private coordinates.
    console.error('Error handling message type:', messageType || 'invalid JSON');
    client.ws.send(JSON.stringify({ type: 'error', payload: {
      message: messageType === 'drive_location_update' && error instanceof Error ? error.message : 'Internal server error',
      ...(requestId ? { request_id: requestId } : {})
    } }));
  }
};

type AuthRequest = { username: string, publicKey: string, previousKeyIds?: string[], avatarUrl?: string | null, driverAvatarUrl?: string | null, statusEmoji?: string | null, statusText?: string | null };
type PendingAuth = {
  challenge: string;
  payload: AuthRequest;
  userId?: string;
  previous?: Awaited<ReturnType<typeof findPreviousIdentity>>;
  normalizedAvatar: ParsedUserAvatarDataUrl | null;
  normalizedDriverAvatar: ParsedDriverAvatarDataUrl | null;
};
const pendingAuth = new WeakMap<ClientConnection, PendingAuth>();
const authError = (client: ClientConnection) => client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Authentication failed' } }));

const handleAuthRequest = async (client: ClientConnection, payload: AuthRequest) => {
  pendingAuth.delete(client);
  const { username, publicKey, previousKeyIds = [] } = payload ?? {};
  if (typeof username !== 'string' || !username || !validPublicKey(publicKey) || !validHistory(previousKeyIds)) return authError(client);

  let normalizedAvatar: ParsedUserAvatarDataUrl | null = null;
  try {
    normalizedAvatar = payload.avatarUrl == null || payload.avatarUrl === ''
      ? null
      : parseUserAvatarDataUrl(payload.avatarUrl, MAX_USER_AVATAR_SIZE_BYTES);
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: error instanceof Error ? error.message : 'Invalid profile picture.' }
    }));
    return;
  }

  if (payload.avatarUrl && !normalizedAvatar) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Profile picture must be a PNG, JPG, or GIF image data URL.' }
    }));
    return;
  }

  let normalizedDriverAvatar: ParsedDriverAvatarDataUrl | null = null;
  try {
    normalizedDriverAvatar = payload.driverAvatarUrl == null || payload.driverAvatarUrl === ''
      ? null
      : parseDriverAvatarDataUrl(payload.driverAvatarUrl, MAX_DRIVER_AVATAR_SIZE_BYTES);
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: error instanceof Error ? error.message : 'Invalid driver avatar.' }
    }));
    return;
  }

  if (payload.driverAvatarUrl && !normalizedDriverAvatar) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Driver avatar must be a PNG or JPG image data URL.' }
    }));
    return;
  }

  const current = await getUserByPublicKey(publicKey);
  const previous = current ? undefined : await findPreviousIdentity(previousKeyIds.map(id => id.toLowerCase()));
  if (previous && !isMlDsaKey(publicKey)) return authError(client);
  const challenge = crypto.randomBytes(32).toString('hex');
  const pending = { challenge, payload, userId: current?.id ?? previous?.id, previous, normalizedAvatar, normalizedDriverAvatar };
  if (await rejectBannedAuth(client, pending)) return;
  pendingAuth.set(client, pending);
  client.ws.send(JSON.stringify({ type: 'auth:challenge', payload: { challenge, previousKeyId: previous?.public_key_id } }));
};

async function rejectBannedAuth(client: ClientConnection, pending: PendingAuth) {
  const normalizedIp = normalizeIp(client.ipAddress);
  const activeBan = await getMatchingActiveBan({
    targetUserId: pending.userId,
    targetPublicKey: pending.payload.publicKey,
    targetIp: normalizedIp
  }) ?? (pending.previous && await getMatchingActiveBan({ targetPublicKey: pending.previous.public_key }));
  if (activeBan) {
    client.ws.send(JSON.stringify({
      type: 'auth:banned',
      payload: {
        reason: activeBan.reason || 'You are banned from this server.',
        blacklistIdentity: activeBan.blacklist_identity === 1,
        blacklistIp: activeBan.blacklist_ip === 1,
        targetIp: normalizedIp || null
      }
    }));
    return true;
  }
  return false;
}

async function applyAuthProfile(pending: PendingAuth, user: Awaited<ReturnType<typeof getUserById>>) {
  const { payload, normalizedAvatar, normalizedDriverAvatar } = pending;
  const { username, publicKey } = payload;
  const nextStatusEmoji = payload.statusEmoji === undefined ? undefined : sanitizeStatusEmojiForProfile(payload.statusEmoji);
  const nextStatusText = payload.statusText === undefined ? undefined : sanitizeStatusTextForProfile(payload.statusText);
  if (!user) {
    const newUserId = crypto.randomUUID();
    const avatarFields = normalizedAvatar
      ? await persistUserAvatar({
          userId: newUserId,
          parsedAvatar: normalizedAvatar,
          existingUser: { avatar_url: null, avatar_storage_provider: null, avatar_storage_key: null, avatar_storage_name: null }
        })
      : {
          avatar_url: null,
          avatar_mime_type: null,
          avatar_storage_provider: null,
          avatar_storage_key: null,
          avatar_storage_name: null
        };
    const driverAvatarFields = normalizedDriverAvatar
      ? await persistDriverAvatar({
          userId: newUserId,
          parsedAvatar: normalizedDriverAvatar,
          existingUser: {
            driver_avatar_url: null,
            driver_avatar_storage_provider: null,
            driver_avatar_storage_key: null,
            driver_avatar_storage_name: null
          }
        })
      : {
          driver_avatar_url: null,
          driver_avatar_mime_type: null,
          driver_avatar_storage_provider: null,
          driver_avatar_storage_key: null,
          driver_avatar_storage_name: null
        };
    user = await createUser(
      username,
      publicKey,
      avatarFields.avatar_url,
      avatarFields.avatar_mime_type,
      avatarFields.avatar_storage_provider,
      avatarFields.avatar_storage_key,
      avatarFields.avatar_storage_name,
      nextStatusEmoji ?? null,
      nextStatusText ?? null,
      newUserId,
      driverAvatarFields
    );
  } else {
    const nextUsername = sanitizeUsernameForProfile(username);
    const shouldUpdateUsername = Boolean(nextUsername && nextUsername !== user.username);
    const shouldUpdateAvatar = payload.avatarUrl !== undefined;
    const shouldUpdateDriverAvatar = payload.driverAvatarUrl !== undefined;
    const shouldUpdateStatusEmoji = payload.statusEmoji !== undefined && (user.status_emoji || null) !== (nextStatusEmoji ?? null);
    const shouldUpdateStatusText = payload.statusText !== undefined && (user.status_text || null) !== (nextStatusText ?? null);

    if (shouldUpdateUsername || shouldUpdateAvatar || shouldUpdateDriverAvatar || shouldUpdateStatusEmoji || shouldUpdateStatusText) {
      const avatarFields = shouldUpdateAvatar
        ? await persistUserAvatar({
            userId: user.id,
            parsedAvatar: normalizedAvatar ?? null,
            existingUser: user
          })
        : {};
      const driverAvatarFields = shouldUpdateDriverAvatar
        ? await persistDriverAvatar({
            userId: user.id,
            parsedAvatar: normalizedDriverAvatar ?? null,
            existingUser: user
          })
        : {};
      await updateUserProfile({
        id: user.id,
        expectedPublicKey: publicKey,
        ...(shouldUpdateUsername ? { username: nextUsername! } : {}),
        ...(shouldUpdateAvatar ? avatarFields : {}),
        ...(shouldUpdateDriverAvatar ? driverAvatarFields : {}),
        ...(shouldUpdateStatusEmoji ? { status_emoji: nextStatusEmoji ?? null } : {}),
        ...(shouldUpdateStatusText ? { status_text: nextStatusText ?? null } : {})
      });
      user = (await getUserById(user.id)) || user;
    }
  }

  return user;
}

const handleAuthResponse = async (client: ClientConnection, payload: { signature: string; previousSignature?: string }) => {
  const pending = pendingAuth.get(client);
  pendingAuth.delete(client);
  if (!pending || !payload) return authError(client);
  const { challenge, previous, userId, payload: { publicKey } } = pending;

  try {
    const message = Buffer.from(previous
      ? JSON.stringify(['roguecord:rotate:v1', challenge, previous.public_key_id, publicKey])
      : challenge, 'utf8');
    if (!await verifyAuthSignature(publicKey, message, payload.signature)
      || (previous && !await verifyAuthSignature(previous.public_key, message, payload.previousSignature))) return authError(client);
    if (await rejectBannedAuth(client, pending)) return;
    const ip = normalizeIp(client.ipAddress) || null;
    const existing = previous ? await rotateUserKey(previous.id, previous.public_key, publicKey, ip)
      : await getUserByPublicKey(publicKey);
    if (existing?.id !== userId) return authError(client);
    const user = await applyAuthProfile(pending, existing);
    if (user.public_key !== publicKey) return authError(client);
    if (await rejectBannedAuth(client, pending)) return;
    if (!await updateUserLastIp(user.id, ip, publicKey)) return authError(client);
    connectionManager.setUserId(client, user.id);
    await finishAuthentication(client, user, !existing);
  } catch (error) {
    console.error('Authentication failed:', error);
    authError(client);
  }
};

async function finishAuthentication(client: ClientConnection, user: Awaited<ReturnType<typeof createUser>>, isNewUser: boolean) {

        const pendingActions = await getPendingModerationActions(user.id);
        if (pendingActions.length > 0) {
          for (const action of pendingActions) {
            await markModerationActionEnforced(action.id);
            client.ws.send(JSON.stringify({
              type: 'moderation_action_enforced',
              payload: {
                actionType: action.action_type,
                reason: action.reason,
                deleteMode: action.delete_mode,
                deleteHours: action.delete_hours,
                blacklistIdentity: action.blacklist_identity === 1,
                blacklistIp: action.blacklist_ip === 1,
                targetIp: action.target_ip
              }
            }));
          }

          // Offline moderation is enforced immediately on next connect.
          client.ws.close(4003, 'Moderation action enforced');
          return;
        }

        const server = await getServer();
        const userWithUpdatedIp = await getResolvedUser(user.id);
        await enableInbox(client, user.id, user.public_key);
        const onlineUserIds = new Set(connectionManager.getOnlineUserIds());
        client.ws.send(JSON.stringify({
          type: 'authenticated',
          payload: { user: serializeMemberForViewer(userWithUpdatedIp || user, user.id, onlineUserIds), server, inbox: 1 }
        }));

        // Send full member list to the newly authenticated user
        const allUsers = await getUsers();
        const persistedS3Config = await getPersistedS3Config();
        const hydratedUsers = server?.id ? await Promise.all(allUsers.map((member) => hydrateUserWithServerRoles(server.id, member))) : allUsers;
        const hydratedUsersWithResolvedAvatars = await Promise.all(
          hydratedUsers.map(async (member: any) => ({
            ...member,
            avatar_url: await buildUserAvatarClientUrl({
              userId: member.id,
              avatarUrl: member.avatar_url,
              avatarStorageProvider: member.avatar_storage_provider,
              avatarStorageKey: member.avatar_storage_key,
              avatarStorageName: member.avatar_storage_name,
              avatarMimeType: member.avatar_mime_type,
              persistedS3Config
            }),
            driver_avatar_url: await buildDriverAvatarClientUrl({
              userId: member.id,
              driverAvatarUrl: member.driver_avatar_url,
              driverAvatarStorageProvider: member.driver_avatar_storage_provider,
              driverAvatarStorageKey: member.driver_avatar_storage_key,
              driverAvatarStorageName: member.driver_avatar_storage_name,
              driverAvatarMimeType: member.driver_avatar_mime_type,
              persistedS3Config
            })
          }))
        );
        const onlineUserIdsList = connectionManager.getOnlineUserIds();
        const onlineUserIdsSet = new Set(onlineUserIdsList);
        const memberIps = Object.fromEntries(
          allUsers.map((member) => [member.id, member.last_ip || connectionManager.getUserIp(member.id) || null])
        );
        client.ws.send(JSON.stringify({
          type: 'member_list',
          payload: {
            members: hydratedUsersWithResolvedAvatars.map((member) => serializeMemberForViewer(member, user.id, onlineUserIdsSet)),
            onlineUserIds: onlineUserIdsList,
            memberIps
          }
        }));

        if (server?.id) {
          await sendServerRoles(client, server.id);
        }

        // Broadcast to others that this user is online, if they weren't already
        if (!connectionManager.isUserOnline(user.id, client)) {
          await broadcastPresenceUpdate(user.id);
        }

        // Send welcome message if new user
        if (isNewUser) {
          const server = await getServer();
          if (server && server.welcomeChannelId) {
            const systemUser = await getOrCreateSystemUser();
            const welcomeContent = `Welcome ${user.username} to the server!`;
            const message = await createMessage(server.welcomeChannelId, systemUser.id, welcomeContent);
            const messageWithUser = await withMessageEmbeds({ ...message, user: systemUser });
            
            connectionManager.broadcastToAuthenticated({
              type: 'new_message',
              payload: { message: messageWithUser }
            });
          }
        }
}

const handleGetChannels = async (client: ClientConnection) => {
  if (!client.userId) return;

  const categories = await getCategories();
  const channels = await getChannels();
  const unreadStates = await getChannelUnreadStatesForUser(client.userId);

  // Create default category and channel if none exist
  if (categories.length === 0 && channels.length === 0) {
    const category = await createCategory('Text Channels', 0);
    const channel = await createChannel(category.id, 'general', 'text', 0);
    categories.push(category);
    channels.push(channel);
    
    // Set welcome channel
    const server = await getServer();
    if (server) {
      await updateServerSettings(server.id, server.title || server.name, server.rulesChannelId || null, channel.id);
    }
  }

  client.ws.send(JSON.stringify({
    type: 'channels_list',
    payload: {
      categories,
      channels,
      unreadStates,
      uncategorized_category_deleted: !channels.some((channel) => channel.category_id == null)
    }
  }));

  const voiceParticipants: Record<string, any[]> = {};
  const callStartTimes: Record<string, number> = {};
  for (const [channelId, room] of rooms.entries()) {
    if (room.callStartedAt != null) {
      callStartTimes[channelId] = room.callStartedAt;
    }
    const users = [];
    for (const [userId, peer] of room.peers.entries()) {
      const user = await getUserById(userId);
      if (user) {
        const resolvedUser = await getResolvedUser(user.id);
        const resolvedAvatarUrl = resolvedUser?.avatar_url || user.avatar_url;
        const resolvedDriverAvatarUrl = resolvedUser?.driver_avatar_url || user.driver_avatar_url;

        users.push({
          id: user.id,
          username: user.username,
          avatar_url: resolvedAvatarUrl,
          driver_avatar_url: resolvedDriverAvatarUrl,
          isMuted: peer.isMuted,
          isDeafened: peer.isDeafened
        });
      }
    }
    voiceParticipants[channelId] = users;
  }

  client.ws.send(JSON.stringify({
    type: 'voice_participants_list',
    payload: { participants: voiceParticipants, callStartTimes }
  }));
};

const handleMarkChannelRead = async (
  client: ClientConnection,
  payload: { channel_id?: string; last_read_message_id?: string; last_read_message_created_at?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.last_read_message_id === 'string' ? payload.last_read_message_id : '';
  const messageCreatedAt = typeof payload?.last_read_message_created_at === 'string' ? payload.last_read_message_created_at : '';

  if (!channelId || !messageId || !messageCreatedAt) {
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    return;
  }

  await markChannelReadUpToMessage({
    userId: client.userId,
    channelId,
    messageId,
    messageCreatedAt
  });
};

const handleCreateChannel = async (
  client: ClientConnection,
  payload: { category_id: string | null, name: string, type: 'text' | 'voice' | 'rss' | 'folder' | 'drive', feed_url?: string }
) => {
  if (!client.userId) return;
  const { category_id, name, type } = payload;

  const normalizedName = (name || '').trim();
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel name is required' } }));
    return;
  }

  if (type !== 'text' && type !== 'voice' && type !== 'rss' && type !== 'folder' && type !== 'drive') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel type' } }));
    return;
  }

  const normalizedFeedUrl = typeof payload.feed_url === 'string' ? payload.feed_url.trim() : '';
  if (type === 'rss') {
    if (!normalizedFeedUrl) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'RSS feed URL is required' } }));
      return;
    }

    try {
      const feedUrl = new URL(normalizedFeedUrl);
      if (feedUrl.protocol !== 'http:' && feedUrl.protocol !== 'https:') {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'RSS feed URL must use http or https' } }));
        return;
      }
    } catch {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid RSS feed URL' } }));
      return;
    }
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to create channels'))) {
    return;
  }

  try {
    const nextPosition = await getNextChannelPosition(category_id);
    const channel = await createChannel(category_id, normalizedName, type, nextPosition, type === 'rss' ? normalizedFeedUrl : null);

    // Broadcast to all authenticated users
    connectionManager.broadcastToAuthenticated({
      type: 'channel_created',
      payload: { channel }
    });
  } catch (error) {
    console.error('Failed to create channel:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create channel' } }));
  }
};

const handleCreateCategory = async (
  client: ClientConnection,
  payload: { name?: string }
) => {
  if (!client.userId) return;

  const normalizedName = typeof payload?.name === 'string' ? payload.name.trim() : '';
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category name is required' } }));
    return;
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to create categories'))) {
    return;
  }

  try {
    const categories = await getCategories();
    const category = await createCategory(normalizedName, categories.length);

    connectionManager.broadcastToAuthenticated({
      type: 'category_created',
      payload: { category }
    });
  } catch (error) {
    console.error('Failed to create category:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create category' } }));
  }
};

const handleReorderChannels = async (
  client: ClientConnection,
  payload: { channels?: Array<{ id?: string; category_id?: string | null; position?: number }> }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to reorder channels'))) {
    return;
  }

  const requestedUpdates = Array.isArray(payload?.channels) ? payload.channels : [];
  if (!requestedUpdates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel reorder payload is required' } }));
    return;
  }

  const existingChannels = await getChannels();
  const existingById = new Map(existingChannels.map((channel) => [channel.id, channel]));

  const normalizedUpdates: Array<{ id: string; category_id: string | null; position: number }> = [];
  const seenIds = new Set<string>();

  for (const entry of requestedUpdates) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    if (!id || seenIds.has(id)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel reorder payload' } }));
      return;
    }

    const existing = existingById.get(id);
    if (!existing) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found for reorder' } }));
      return;
    }

    const position = Number(entry?.position);
    if (!Number.isInteger(position) || position < 0) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid channel reorder position' } }));
      return;
    }

    const categoryId = typeof entry?.category_id === 'string'
      ? entry.category_id
      : entry?.category_id === null
        ? null
        : existing.category_id;

    normalizedUpdates.push({ id, category_id: categoryId, position });
    seenIds.add(id);
  }

  try {
    await reorderChannels(normalizedUpdates);
    const channels = await getChannels();

    connectionManager.broadcastToAuthenticated({
      type: 'channels_reordered',
      payload: { channels }
    });
  } catch (error) {
    console.error('Failed to reorder channels:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder channels' } }));
  }
};

const handleReorderCategories = async (
  client: ClientConnection,
  payload: { categories?: Array<{ id?: string; position?: number }> }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to reorder categories'))) {
    return;
  }

  const requestedUpdates = Array.isArray(payload?.categories) ? payload.categories : [];
  if (!requestedUpdates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category reorder payload is required' } }));
    return;
  }

  const existingCategories = await getCategories();
  const existingById = new Map(existingCategories.map((category) => [category.id, category]));
  const normalizedUpdates: Array<{ id: string; position: number }> = [];
  const seenIds = new Set<string>();

  for (const entry of requestedUpdates) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    if (!id || seenIds.has(id) || !existingById.has(id)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid category reorder payload' } }));
      return;
    }

    const position = Number(entry?.position);
    if (!Number.isInteger(position) || position < 0) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid category reorder position' } }));
      return;
    }

    normalizedUpdates.push({ id, position });
    seenIds.add(id);
  }

  try {
    await reorderCategories(normalizedUpdates);
    const categories = await getCategories();

    connectionManager.broadcastToAuthenticated({
      type: 'categories_reordered',
      payload: { categories }
    });
  } catch (error) {
    console.error('Failed to reorder categories:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder categories' } }));
  }
};

const handleDeleteCategory = async (client: ClientConnection, payload: { category_id?: string }) => {
  if (!client.userId) return;

  const categoryId = typeof payload?.category_id === 'string' ? payload.category_id : '';
  if (!categoryId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category ID is required' } }));
    return;
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete categories'))) {
    return;
  }

  const categories = await getCategories();
  if (!categories.some((category) => category.id === categoryId)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category not found' } }));
    return;
  }

  if (await categoryHasChannels(categoryId)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category must be empty before deletion' } }));
    return;
  }

  try {
    await deleteCategory(categoryId);
    const nextCategories = await getCategories();

    connectionManager.broadcastToAuthenticated({
      type: 'category_deleted',
      payload: { category_id: categoryId, categories: nextCategories }
    });
  } catch (error) {
    console.error('Failed to delete category:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete category' } }));
  }
};

const handleDeleteUncategorizedCategory = async (client: ClientConnection) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete categories'))) {
    return;
  }

  const channels = await getChannels();
  if (channels.some((channel) => channel.category_id == null)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Category must be empty before deletion' } }));
    return;
  }

  connectionManager.broadcastToAuthenticated({
    type: 'uncategorized_category_deleted',
    payload: {}
  });
};

const handleDeleteChannel = async (client: ClientConnection, payload: { channel_id: string }) => {
  if (!client.userId) return;
  const { channel_id } = payload;

  if (!channel_id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel ID is required' } }));
    return;
  }

  if (!(await requireServerPermission(client, 'manage_channels', 'Insufficient permissions to delete channels'))) {
    return;
  }

  const channel = await getChannelById(channel_id);
  if (!channel) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found' } }));
    return;
  }

  try {
    await deleteChannel(channel_id);

    if (channel.type === 'voice' || channel.type === 'drive') {
      driveParticipants.removeChannel(channel_id);
      if (channel.type === 'drive') {
        trackRecordings.shutdownChannel(channel_id);
        void abandonDriveRunsForChannel(channel_id).catch(console.error);
      }
      const room = rooms.get(channel_id);
      if (room) {
        for (const peer of room.peers.values()) {
          for (const transport of peer.transports.values()) {
            try {
              if (typeof transport.close === 'function') transport.close();
            } catch (error) {
              console.warn('[WebRTC][server] Failed to close transport during channel deletion', { channel_id, error });
            }
          }
        }
        logVoiceCallEnded(channel_id, room);
        closeRouterSafely(room);
        if (rooms.get(channel_id) === room) rooms.delete(channel_id);
      }
      clearVoiceChannelStats(channel_id);
    }

    if (channel.type === 'folder') {
      try {
        const channelDir = getSafeChannelFilesDir(channel_id);
        if (fs.existsSync(channelDir)) {
          fs.rmSync(channelDir, { recursive: true, force: true });
        }
      } catch (cleanupError) {
        console.warn('Failed to cleanup folder channel files directory:', cleanupError);
      }
    }

    connectionManager.broadcastToAuthenticated({
      type: 'channel_deleted',
      payload: { channel_id }
    });
  } catch (error) {
    console.error('Failed to delete channel:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete channel' } }));
  }
};

const MESSAGE_PAGE_SIZE = 25;

const handleGetMessages = async (
  client: ClientConnection,
  payload: { channel_id: string; before_created_at?: string; before_id?: string; limit?: number }
) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  if (!channel_id) return;

  const beforeCreatedAt = typeof payload.before_created_at === 'string' ? payload.before_created_at : undefined;
  const beforeId = typeof payload.before_id === 'string' ? payload.before_id : undefined;

  const before = beforeCreatedAt && beforeId
    ? {
        createdAt: beforeCreatedAt,
        id: beforeId
      }
    : undefined;
  const isOlderPageRequest = Boolean(before);

  // Ideally verify user has access to this channel's server
  const page = await getChannelMessages(channel_id, MESSAGE_PAGE_SIZE, before);
  const messagesWithAttachments = await enrichMessageAttachmentsForClient(page.messages);
  const oldestMessage = page.messages[0];

  client.ws.send(JSON.stringify({
    type: 'messages_list',
    payload: {
      channel_id,
      messages: messagesWithAttachments,
      has_more: page.hasMore,
      page_size: MESSAGE_PAGE_SIZE,
      is_older_page: isOlderPageRequest,
      request_before_created_at: beforeCreatedAt || null,
      request_before_id: beforeId || null,
      before_created_at: oldestMessage?.created_at || null,
      before_id: oldestMessage?.id || null
    }
  }));
};

const handleBeginFileUpload = async (
  client: ClientConnection,
  payload: { kind?: 'message_attachment' | 'folder_file'; channel_id?: string; file_name?: string; mime_type?: string; size_bytes?: number }
) => {
  if (!client.userId) return;

  const kind = payload?.kind === 'folder_file' ? 'folder_file' : 'message_attachment';
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id.trim() : '';
  const originalName = sanitizeUploadFileName(typeof payload?.file_name === 'string' ? payload.file_name : 'attachment');
  const mimeType = typeof payload?.mime_type === 'string' && payload.mime_type.trim() ? payload.mime_type.trim() : null;
  const expectedSize = typeof payload?.size_bytes === 'number' ? payload.size_bytes : Number(payload?.size_bytes);

  if (!channelId || !Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > MAX_UPLOAD_FILE_SIZE_BYTES) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid upload metadata' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found' } }));
    return;
  }

  if (kind === 'folder_file') {
    if (channel.type !== 'folder') {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
      return;
    }

    if (!(await requireServerPermission(client, 'manage_folder_files', 'Insufficient permissions to upload files'))) {
      return;
    }
  } else if (channel.type !== 'text' && channel.type !== 'rss') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message channel not found' } }));
    return;
  }

  const extension = getNormalizedFileExtension(originalName);
  if (extension && BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension)) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: `Upload blocked: .${extension} files are not allowed.` }
    }));
    return;
  }

  const upload = createPendingUpload({
    kind,
    channelId,
    userId: client.userId,
    originalName,
    mimeType,
    expectedSize
  });

  client.ws.send(JSON.stringify({
    type: 'file_upload_ready',
    payload: {
      upload_id: upload.uploadId,
      channel_id: channelId,
      kind,
      chunk_size_bytes: MAX_UPLOAD_CHUNK_SIZE_BYTES,
      max_file_size_bytes: MAX_UPLOAD_FILE_SIZE_BYTES
    }
  }));
};

const appendUploadChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string },
  ackType: string,
  expectedKind?: 'track_recording'
) => {
  if (!client.userId) return;

  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  const offset = typeof payload?.offset === 'number' ? payload.offset : Number(payload?.offset);
  const dataBase64 = typeof payload?.data_base64 === 'string' ? payload.data_base64 : '';
  // Recording-upload errors carry a machine-readable code and the upload id so the driver's
  // durable queue can tell its own failures apart from unrelated socket errors and decide
  // whether a retry can still succeed.
  const sendError = (message: string, code?: string) => {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: {
        message,
        ...(uploadId ? { upload_id: uploadId } : {}),
        ...(expectedKind && code ? { code } : {})
      }
    }));
  };

  if (!uploadId || !Number.isFinite(offset) || offset < 0 || !dataBase64) {
    sendError('Invalid upload chunk payload', 'invalid_chunk');
    return;
  }

  if (expectedKind) {
    const pending = getPendingUpload(uploadId);
    if (!pending || pending.userId !== client.userId || pending.kind !== expectedKind) {
      // The server may have restarted or the session may have been cleaned up; the client can
      // re-run drive_recording_begin and retry, so this must stay retryable.
      sendError('Upload session not found', 'upload_session_not_found');
      return;
    }
  }

  try {
    const buffer = Buffer.from(dataBase64, 'base64');
    const upload = appendPendingUploadChunk(uploadId, buffer, offset);
    client.ws.send(JSON.stringify({
      type: ackType,
      payload: {
        upload_id: uploadId,
        received_bytes: upload.receivedBytes,
        total_bytes: upload.expectedSize,
        done: upload.receivedBytes === upload.expectedSize
      }
    }));
  } catch (error) {
    sendError(error instanceof Error ? error.message : 'Failed to append upload chunk', 'chunk_failed');
  }
};

const handleUploadFileChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string }
) => appendUploadChunk(client, payload, 'file_upload_chunk_ack');

const handleDriveRecordingBegin = async (
  client: ClientConnection,
  payload: { run_id?: string; mime_type?: string; size_bytes?: number }
) => {
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  const sendError = (message: string, code: string) => {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message, code, ...(runId ? { run_id: runId } : {}) }
    }));
  };
  if (!client.userId) {
    sendError('Authentication required.', 'auth_required');
    return;
  }
  const mimeType = normalizeTrackRecordingMimeType(payload?.mime_type);
  const expectedSize = typeof payload?.size_bytes === 'number' ? payload.size_bytes : Number(payload?.size_bytes);
  if (!validDriveId(runId) || !mimeType || !Number.isFinite(expectedSize) || expectedSize <= 0 || expectedSize > MAX_TRACK_RECORDING_SIZE_BYTES) {
    sendError('Invalid drive recording metadata', 'invalid_metadata');
    return;
  }

  const run = await driveTracksStore.getRunById(runId);
  if (!run || run.user_id !== client.userId) {
    sendError('Track run not found', 'run_not_found');
    return;
  }

  const extension = getTrackRecordingFileExtension(mimeType);
  if (!extension) {
    sendError('Unsupported drive recording format', 'unsupported_format');
    return;
  }

  const upload = createPendingUpload({
    kind: 'track_recording',
    channelId: run.channel_id,
    userId: client.userId,
    runId,
    originalName: `drive-run-${runId}.${extension}`,
    mimeType,
    expectedSize
  });

  client.ws.send(JSON.stringify({
    type: 'drive_recording_ready',
    payload: {
      upload_id: upload.uploadId,
      run_id: runId,
      chunk_size_bytes: MAX_UPLOAD_CHUNK_SIZE_BYTES,
      max_file_size_bytes: MAX_TRACK_RECORDING_SIZE_BYTES
    }
  }));
};

const handleDriveRecordingChunk = async (
  client: ClientConnection,
  payload: { upload_id?: string; offset?: number; data_base64?: string }
) => appendUploadChunk(client, payload, 'drive_recording_chunk_ack', 'track_recording');

const handleDriveRecordingAbort = async (client: ClientConnection, payload: { upload_id?: string }) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  if (!uploadId) return;
  const pending = getPendingUpload(uploadId);
  if (!pending || pending.userId !== client.userId || pending.kind !== 'track_recording') return;
  abortPendingUpload(uploadId);
  client.ws.send(JSON.stringify({ type: 'drive_recording_aborted', payload: { upload_id: uploadId } }));
};

const handleDriveRecordingComplete = async (
  client: ClientConnection,
  payload: { upload_id?: string; duration_ms?: number }
) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  const pending = uploadId ? getPendingUpload(uploadId) : null;
  if (!pending || pending.kind !== 'track_recording' || pending.userId !== client.userId || !pending.runId) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: {
        message: 'Recording upload session not found',
        code: 'upload_session_not_found',
        ...(uploadId ? { upload_id: uploadId } : {})
      }
    }));
    return;
  }

  const rawDuration = typeof payload?.duration_ms === 'number' ? payload.duration_ms : Number(payload?.duration_ms);
  const durationMs = Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.min(Math.round(rawDuration), TRACK_RECORDING_MAX_DURATION_MS + TRACK_RECORDING_DURATION_SLACK_MS)
    : null;
  if (durationMs === null) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: 'Invalid recording duration', code: 'invalid_duration', run_id: pending.runId, upload_id: uploadId }
    }));
    return;
  }

  try {
    const run = await driveTracksStore.getRunById(pending.runId);
    if (!run || run.user_id !== client.userId) throw new Error('Track run not found');
    // Retried uploads overwrite the previous clip for the run; remember it for cleanup.
    const previousRecording = await driveTracksStore.getRunRecording(pending.runId).catch(() => null);

    const storageRuntime = await getStorageRuntimeConfig();
    const mimeType = pending.mimeType || 'video/webm';
    const finalized = storageRuntime.storageType === 's3' && storageRuntime.s3Config
      ? await finalizePendingUpload(uploadId, {
          storageType: 's3',
          s3Config: storageRuntime.s3Config,
          s3KeyOverride: buildTrackRecordingS3Key(storageRuntime.s3Config.prefix, pending.runId, pending.storageName)
        })
      : await finalizePendingUpload(uploadId, {
          storageType: 'data_dir',
          localTargetPath: getSafeLocalTrackRecordingPath(pending.runId, pending.storageName)
        });

    const saved = await driveTracksStore.setRunRecording(pending.runId, {
      storage_provider: finalized.storageProvider,
      storage_key: finalized.storageKey,
      storage_name: finalized.storageName,
      mime_type: mimeType,
      size_bytes: pending.expectedSize,
      duration_ms: durationMs
    });
    if (!saved) {
      // The run was deleted while the clip was uploading; do not leave an orphaned file behind.
      await deleteTrackRecording({
        runId: pending.runId,
        storageProvider: finalized.storageProvider,
        storageKey: finalized.storageKey,
        storageName: finalized.storageName,
        persistedS3Config: storageRuntime.s3Config ?? null
      });
      throw new Error('Track run no longer exists');
    }
    trackRecordings.complete(pending.runId);

    if (previousRecording
      && !(previousRecording.storage_provider === finalized.storageProvider && previousRecording.storage_name === finalized.storageName)) {
      await deleteTrackRecording({
        runId: pending.runId,
        storageProvider: previousRecording.storage_provider,
        storageKey: previousRecording.storage_key,
        storageName: previousRecording.storage_name,
        persistedS3Config: storageRuntime.s3Config ?? null
      }).catch(() => { /* the new clip is already saved; a stale file is non-fatal */ });
    }

    connectionManager.broadcastToAuthenticated({
      type: 'drive_track_recording_ready',
      payload: { channel_id: run.channel_id, track_id: run.track_id, run_id: pending.runId }
    });
    client.ws.send(JSON.stringify({ type: 'drive_recording_saved', payload: { run_id: pending.runId } }));
  } catch (error) {
    try { abortPendingUpload(uploadId); } catch { /* ignore */ }
    const message = error instanceof Error ? error.message : 'Failed to save the recording';
    // A missing run means the clip can never be attached; any other failure can be retried.
    const code = message === 'Track run not found' || message === 'Track run no longer exists' ? 'run_not_found' : 'save_failed';
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message, code, run_id: pending.runId, upload_id: uploadId }
    }));
  }
};

const handleDriveRecordingUrl = async (client: ClientConnection, payload: { run_id?: string; request_id?: string }) => {
  const requestId = typeof payload?.request_id === 'string' ? payload.request_id : null;
  const replyError = (message: string) => {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId } }));
  };
  if (!client.userId) {
    replyError('Authentication required.');
    return;
  }
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  if (!validDriveId(runId)) {
    replyError('Run identifier is required.');
    return;
  }

  const recording = await driveTracksStore.getRunRecording(runId);
  if (!recording) {
    replyError('No recording is available for this run.');
    return;
  }

  const extension = path.extname(recording.storage_name) || '.webm';
  const url = await buildTrackRecordingClientUrl({
    runId,
    storageProvider: recording.storage_provider,
    storageKey: recording.storage_key,
    storageName: recording.storage_name,
    mimeType: recording.mime_type,
    persistedS3Config: await getPersistedS3Config(),
    download: true
  });
  if (!url) {
    replyError('Recording is not available right now.');
    return;
  }

  client.ws.send(JSON.stringify({
    type: 'drive_recording_url',
    payload: {
      request_id: requestId,
      run_id: runId,
      url,
      file_name: `drive-run-${runId}${extension}`,
      mime_type: recording.mime_type
    }
  }));
};

const handleDriveRecordingStatus = async (client: ClientConnection, payload: { run_id?: string; request_id?: string }) => {
  const requestId = typeof payload?.request_id === 'string' ? payload.request_id : null;
  const replyError = (message: string) => {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message, request_id: requestId } }));
  };
  if (!client.userId) {
    replyError('Authentication required.');
    return;
  }
  const runId = typeof payload?.run_id === 'string' ? payload.run_id.trim() : '';
  if (!validDriveId(runId)) {
    replyError('Run identifier is required.');
    return;
  }

  // Used by the client's durable upload queue so a retried clip is not uploaded twice.
  const recording = await driveTracksStore.getRunRecording(runId).catch(() => null);
  client.ws.send(JSON.stringify({
    type: 'drive_recording_status',
    payload: { request_id: requestId, run_id: runId, has_recording: Boolean(recording) }
  }));
};

const createMessageAttachmentRecord = async (input: {
  channelId: string;
  messageId: string;
  originalName: string;
  storageName: string;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
  mimeType: string | null;
  sizeBytes: number;
}) => {
  const createdAttachment = await createMessageAttachment({
    messageId: input.messageId,
    originalName: input.originalName,
    storageName: input.storageName,
    storageProvider: input.storageProvider,
    storageKey: input.storageKey,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes
  });

  return {
    ...createdAttachment,
    url: await buildAttachmentReadUrl({
      storageProvider: input.storageProvider,
      channelId: input.channelId,
      storageName: input.storageName,
      storageKey: input.storageKey,
      originalName: input.originalName,
      mimeType: input.mimeType,
      persistedS3Config: await getPersistedS3Config()
    })
  };
};

const handleCompleteFileUpload = async (
  client: ClientConnection,
  payload: { upload_id?: string; content?: string; reply_to_message_id?: string | null }
) => {
  if (!client.userId) return;

  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  if (!uploadId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Upload ID is required' } }));
    return;
  }

  const pendingUpload = getPendingUpload(uploadId);
  if (!pendingUpload || pendingUpload.userId !== client.userId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Upload session not found' } }));
    return;
  }

  if (pendingUpload.kind === 'folder_file' && !(await requireServerPermission(client, 'manage_folder_files', 'Insufficient permissions to upload files'))) {
    return;
  }

  try {
    const storageRuntime = await getStorageRuntimeConfig();
    const finalized = storageRuntime.storageType === 's3' && storageRuntime.s3Config
      ? await finalizePendingUpload(uploadId, {
          storageType: 's3',
          s3Config: storageRuntime.s3Config,
          s3Prefix: storageRuntime.s3Config.prefix
        })
      : await finalizePendingUpload(uploadId, {
          storageType: 'data_dir',
          localTargetPath: (() => {
            ensureChannelFilesDir(pendingUpload.channelId);
            return resolveSafeStoredFilePath(pendingUpload.channelId, pendingUpload.storageName);
          })()
        });

    if (pendingUpload.kind === 'folder_file') {
      const user = await getUserById(client.userId);
      if (!user) {
        throw new Error('User not found');
      }

      const created = await createFolderChannelFile({
        channelId: pendingUpload.channelId,
        originalName: pendingUpload.originalName,
        storageName: pendingUpload.storageName,
        storageProvider: finalized.storageProvider,
        storageKey: finalized.storageKey,
        mimeType: pendingUpload.mimeType,
        sizeBytes: pendingUpload.expectedSize,
        uploaderUserId: client.userId
      });

      connectionManager.broadcastToAuthenticated({
        type: 'folder_file_uploaded',
        payload: {
          channel_id: pendingUpload.channelId,
          file: {
            ...created,
            uploader_username: user.username
          }
        }
      });

      client.ws.send(JSON.stringify({
        type: 'folder_upload_success',
        payload: { channel_id: pendingUpload.channelId, file_id: created.id }
      }));
      return;
    }

    const channelId = pendingUpload.channelId;
    const content = typeof payload?.content === 'string' ? payload.content : '';
    const replyToMessageId = typeof payload?.reply_to_message_id === 'string' && payload.reply_to_message_id.trim()
      ? payload.reply_to_message_id.trim()
      : null;

    const channel = await getChannelById(channelId);
    if (!channel) {
      throw new Error('Channel not found');
    }

    const user = await getUserById(client.userId);
    if (!user) {
      throw new Error('User not found');
    }

    if (channel.type === 'rss' && !(await hasResolvedPermission(client.userId, 'send_rss_messages'))) {
      throw new Error('RSS channels are read-only for your role');
    }

    let replyToMessage = null;
    if (replyToMessageId) {
      replyToMessage = await getMessageById(replyToMessageId);
      if (!replyToMessage || replyToMessage.channel_id !== channelId) {
        throw new Error('Reply target not found');
      }
    }

    const message = await createMessage(channelId, client.userId, content || '', replyToMessageId);
    const createdAttachment = await createMessageAttachmentRecord({
      channelId,
      messageId: message.id,
      originalName: pendingUpload.originalName,
      storageName: pendingUpload.storageName,
      storageProvider: finalized.storageProvider,
      storageKey: finalized.storageKey,
      mimeType: pendingUpload.mimeType,
      sizeBytes: pendingUpload.expectedSize
    });

    await markChannelReadUpToMessage({
      userId: client.userId,
      channelId,
      messageId: message.id,
      messageCreatedAt: message.created_at
    });

    const replyAttachmentMap = replyToMessage ? await getMessageAttachments([replyToMessage.id]) : {};
    const replyUser = replyToMessage ? await getResolvedUser(replyToMessage.user_id) : null;

    const messageWithUser = await withMessageEmbeds({
      ...message,
      user,
      attachments: [createdAttachment],
      reactions: message.reactions || [],
      reply_to_message: replyToMessage && replyUser
        ? {
            ...replyToMessage,
            user: replyUser,
            attachments: replyAttachmentMap[replyToMessage.id] || []
          }
        : null
    });

    connectionManager.broadcastToAuthenticated({
      type: 'new_message',
      payload: { message: messageWithUser }
    });
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: error instanceof Error ? error.message : 'Failed to finalize upload' }
    }));
  }
};

const handleAbortFileUpload = async (client: ClientConnection, payload: { upload_id?: string }) => {
  if (!client.userId) return;
  const uploadId = typeof payload?.upload_id === 'string' ? payload.upload_id.trim() : '';
  if (!uploadId) {
    return;
  }
  abortPendingUpload(uploadId);
  client.ws.send(JSON.stringify({ type: 'file_upload_aborted', payload: { upload_id: uploadId } }));
};

const handleSendMessage = async (client: ClientConnection, payload: { channel_id: string, content: string, reply_to_message_id?: string | null, attachments?: Array<{ file_name?: string; mime_type?: string; data_base64?: string }> }) => {
  if (!client.userId) return;
  const { channel_id, content } = payload;
  const replyToMessageId = typeof payload.reply_to_message_id === 'string' && payload.reply_to_message_id.trim()
    ? payload.reply_to_message_id.trim()
    : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (!channel_id || (!content && attachments.length === 0)) return;

  const channel = await getChannelById(channel_id);
  if (!channel) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Channel not found' } }));
    return;
  }

  const user = await getResolvedUser(client.userId);
  if (!user) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
    return;
  }

  if (channel.type === 'rss' && !(await hasResolvedPermission(client.userId, 'send_rss_messages'))) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'RSS channels are read-only for your role' } }));
    return;
  }

  let replyToMessage = null;
  if (replyToMessageId) {
    replyToMessage = await getMessageById(replyToMessageId);
    if (!replyToMessage || replyToMessage.channel_id !== channel_id) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Reply target not found' } }));
      return;
    }
  }

  const message = await createMessage(channel_id, client.userId, content || '', replyToMessageId);

  const createdAttachments: Array<Record<string, unknown>> = [];

  for (const attachment of attachments) {
    const originalName = sanitizeFileName(typeof attachment?.file_name === 'string' ? attachment.file_name : 'attachment');
    const mimeType = typeof attachment?.mime_type === 'string' && attachment.mime_type.trim() ? attachment.mime_type.trim() : null;
    if (typeof attachment?.data_base64 !== 'string') {
      continue;
    }
    const dataBase64 = attachment.data_base64;

    let fileBuffer: Buffer;
    try {
      fileBuffer = Buffer.from(dataBase64, 'base64');
    } catch {
      continue;
    }
    const normalizedBase64 = dataBase64.replace(/\s+/g, '');
    const canonicalBase64 = fileBuffer.toString('base64');
    const isValidBase64 = normalizedBase64 === canonicalBase64
      || normalizedBase64 === canonicalBase64.replace(/=+$/, '');
    if (!isValidBase64 || fileBuffer.length > MAX_FOLDER_FILE_SIZE_BYTES) {
      continue;
    }

    const extension = getNormalizedFileExtension(originalName);
    if (extension && BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension)) {
      continue;
    }

    const ext = path.extname(originalName).slice(0, 20);
    const storageName = `${crypto.randomUUID()}${ext}`;
    const storageRuntime = await getStorageRuntimeConfig();
    let storageProvider: 'data_dir' | 's3' = 'data_dir';
    let storageKey: string | null = null;

    if (storageRuntime.storageType === 's3' && storageRuntime.s3Config) {
      storageProvider = 's3';
      storageKey = buildS3StorageKey(storageRuntime.s3Config.prefix, channel_id, storageName);
      await uploadFileToS3({
        config: storageRuntime.s3Config,
        key: storageKey,
        buffer: fileBuffer,
        mimeType
      });
    } else {
      const filePath = resolveSafeStoredFilePath(channel_id, storageName);
      ensureChannelFilesDir(channel_id);
      fs.writeFileSync(filePath, fileBuffer);
    }

    const createdAttachment = await createMessageAttachment({
      messageId: message.id,
      originalName,
      storageName,
      storageProvider,
      storageKey,
      mimeType,
      sizeBytes: fileBuffer.length
    });

    createdAttachments.push({
      ...createdAttachment,
      url: await buildAttachmentReadUrl({
        storageProvider,
        channelId: channel_id,
        storageName,
        storageKey,
        originalName,
        mimeType,
        persistedS3Config: storageRuntime.storageType === 's3' ? storageRuntime.s3Config : null
      })
    });
  }

  await markChannelReadUpToMessage({
    userId: client.userId,
    channelId: channel_id,
    messageId: message.id,
    messageCreatedAt: message.created_at
  });
  
  const replyAttachmentMap = replyToMessage ? await getMessageAttachments([replyToMessage.id]) : {};
  const replyUser = replyToMessage ? await getUserById(replyToMessage.user_id) : null;

  const messageWithUser = await withMessageEmbeds({
    ...message,
    user,
    attachments: createdAttachments,
    reactions: message.reactions || [],
    reply_to_message: replyToMessage && replyUser
      ? {
          ...replyToMessage,
          user: replyUser,
          attachments: replyAttachmentMap[replyToMessage.id] || []
        }
      : null
  });

  // Broadcast to all authenticated users (for simplicity, as requested)
  // A better approach would be to broadcast only to users in the server
  connectionManager.broadcastToAuthenticated({
    type: 'new_message',
    payload: { message: messageWithUser }
  });
};

const handleToggleMessageReaction = async (
  client: ClientConnection,
  payload: { channel_id?: string; message_id?: string; emoji?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.message_id === 'string' ? payload.message_id : '';
  const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : '';
  if (!channelId || !messageId || !emoji) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid reaction payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message channel not found' } }));
    return;
  }

  const message = await getMessageById(messageId);
  if (!message || message.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message not found' } }));
    return;
  }

  await toggleMessageReaction(messageId, client.userId, emoji);
  const reactions = await getMessageReactionSummary(messageId);

  connectionManager.broadcastToAuthenticated({
    type: 'message_reactions_updated',
    payload: {
      channel_id: channelId,
      message_id: messageId,
      reactions
    }
  });

  client.ws.send(JSON.stringify({
    type: 'message_reaction_toggled',
    payload: {
      channel_id: channelId,
      message_id: messageId,
      reactions
    }
  }));
};

const handleFolderListFiles = async (client: ClientConnection, payload: { channel_id?: string }) => {
  if (!client.userId) return;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channelId) return;

  const channel = await getChannelById(channelId);
  if (!channel || channel.type !== 'folder') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
    return;
  }

  const files = await getFolderChannelFiles(channelId);
  client.ws.send(JSON.stringify({
    type: 'folder_files_list',
    payload: { channel_id: channelId, files }
  }));
};

const handleFolderUploadFile = async (
  client: ClientConnection,
  payload: { channel_id?: string; file_name?: string; mime_type?: string; data_base64?: string }
) => {
  if (!client.userId) return;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const originalName = sanitizeFileName(typeof payload?.file_name === 'string' ? payload.file_name : '');
  const mimeType = typeof payload?.mime_type === 'string' && payload.mime_type.trim() ? payload.mime_type.trim() : null;
  const dataBase64 = payload?.data_base64;

  if (!channelId || typeof dataBase64 !== 'string') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid upload payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || channel.type !== 'folder') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
    return;
  }

  const permissionContext = await requireServerPermission(client, 'manage_folder_files', 'Insufficient permissions to upload files');
  if (!permissionContext) {
    return;
  }
  const user = permissionContext.user;

  let fileBuffer: Buffer;
  try {
    fileBuffer = Buffer.from(dataBase64, 'base64');
  } catch {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid file payload encoding' } }));
    return;
  }

  if (fileBuffer.length > MAX_FOLDER_FILE_SIZE_BYTES) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Uploaded file exceeds size limit (25 MB)' } }));
    return;
  }

  const extension = getNormalizedFileExtension(originalName);
  if (extension && BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(extension)) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: {
        message: `Upload blocked: .${extension} files are not allowed in folder channels.`
      }
    }));
    return;
  }

  const ext = path.extname(originalName).slice(0, 20);
  const storageName = `${crypto.randomUUID()}${ext}`;
  let filePath: string | null = null;

  try {
    const storageRuntime = await getStorageRuntimeConfig();
    let storageProvider: 'data_dir' | 's3' = 'data_dir';
    let storageKey: string | null = null;

    if (storageRuntime.storageType === 's3' && storageRuntime.s3Config) {
      storageProvider = 's3';
      storageKey = buildS3StorageKey(storageRuntime.s3Config.prefix, channelId, storageName);
      await uploadFileToS3({
        config: storageRuntime.s3Config,
        key: storageKey,
        buffer: fileBuffer,
        mimeType
      });
    } else {
      filePath = resolveSafeStoredFilePath(channelId, storageName);
      ensureChannelFilesDir(channelId);
      fs.writeFileSync(filePath, fileBuffer);
    }

    const created = await createFolderChannelFile({
      channelId,
      originalName,
      storageName,
      storageProvider,
      storageKey,
      mimeType,
      sizeBytes: fileBuffer.length,
      uploaderUserId: client.userId
    });

    const payloadFile = {
      ...created,
      uploader_username: user.username
    };

    connectionManager.broadcastToAuthenticated({
      type: 'folder_file_uploaded',
      payload: {
        channel_id: channelId,
        file: payloadFile
      }
    });

    client.ws.send(JSON.stringify({
      type: 'folder_upload_success',
      payload: { channel_id: channelId, file_id: created.id }
    }));
  } catch (error) {
    try {
      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // no-op
    }
    console.error('Failed to upload folder file:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to upload file' } }));
  }
};

const handleFolderDownloadFile = async (
  client: ClientConnection,
  payload: { channel_id?: string; file_id?: string }
) => {
  if (!client.userId) return;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const fileId = typeof payload?.file_id === 'string' ? payload.file_id : '';
  if (!channelId || !fileId) return;

  const channel = await getChannelById(channelId);
  if (!channel || channel.type !== 'folder') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
    return;
  }

  const file = await getFolderChannelFileById(fileId);
  if (!file || file.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'File not found' } }));
    return;
  }

  try {
    let fileBuffer: Buffer;
    if (file.storage_provider === 's3') {
      const persistedS3Config = await getPersistedS3Config();
      if (!persistedS3Config || !file.storage_key) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'S3 storage is not configured for this file' } }));
        return;
      }
      fileBuffer = await downloadFileFromS3({ config: persistedS3Config, key: file.storage_key });
    } else {
      const fullPath = resolveSafeStoredFilePath(channelId, file.storage_name);
      if (!fs.existsSync(fullPath)) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Stored file is missing' } }));
        return;
      }
      fileBuffer = fs.readFileSync(fullPath);
    }

    const dataBase64 = fileBuffer.toString('base64');
    client.ws.send(JSON.stringify({
      type: 'folder_file_download',
      payload: {
        channel_id: channelId,
        file: {
          id: file.id,
          original_name: file.original_name,
          mime_type: file.mime_type,
          size_bytes: file.size_bytes
        },
        data_base64: dataBase64
      }
    }));
  } catch (error) {
    console.error('Failed to read folder file:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to download file' } }));
  }
};

const handleFolderDeleteFile = async (
  client: ClientConnection,
  payload: { channel_id?: string; file_id?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const fileId = typeof payload?.file_id === 'string' ? payload.file_id : '';
  if (!channelId || !fileId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid delete payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || channel.type !== 'folder') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
    return;
  }

  if (!(await requireServerPermission(client, 'manage_folder_files', 'Insufficient permissions to delete files'))) {
    return;
  }

  const file = await getFolderChannelFileById(fileId);
  if (!file || file.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'File not found' } }));
    return;
  }

  try {
    if (file.storage_provider === 's3') {
      const persistedS3Config = await getPersistedS3Config();
      if (persistedS3Config && file.storage_key) {
        await deleteFileFromS3({ config: persistedS3Config, key: file.storage_key });
      }
    } else {
      const fullPath = resolveSafeStoredFilePath(channelId, file.storage_name);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch (error) {
    console.error('Failed to delete stored folder file:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete file' } }));
    return;
  }

  try {
    await deleteFolderChannelFileById(file.id);
  } catch (error) {
    console.error('Failed to delete folder file metadata:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete file' } }));
    return;
  }

  connectionManager.broadcastToAuthenticated({
    type: 'folder_file_deleted',
    payload: {
      channel_id: channelId,
      file_id: file.id
    }
  });

  client.ws.send(JSON.stringify({
    type: 'folder_delete_success',
    payload: {
      channel_id: channelId,
      file_id: file.id
    }
  }));
};

const handleDeleteMessage = async (
  client: ClientConnection,
  payload: { channel_id?: string; message_id?: string }
) => {
  if (!client.userId) return;

  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const messageId = typeof payload?.message_id === 'string' ? payload.message_id : '';
  if (!channelId || !messageId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid delete payload' } }));
    return;
  }

  const channel = await getChannelById(channelId);
  if (!channel || (channel.type !== 'text' && channel.type !== 'rss')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message channel not found' } }));
    return;
  }

  const message = await getMessageById(messageId);
  if (!message || message.channel_id !== channelId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Message not found' } }));
    return;
  }

  if (message.user_id !== client.userId) {
    const permissionContext = await requireServerPermission(client, 'manage_messages', 'Insufficient permissions to delete message');
    if (!permissionContext) {
      return;
    }

    const messageAuthor = await getUserById(message.user_id);
    const messageAuthorRoles = messageAuthor
      ? await getUserServerRoles(permissionContext.serverId, messageAuthor.id, messageAuthor.role)
      : [];

    if (messageAuthor && getHighestRolePosition(messageAuthorRoles) >= getHighestRolePosition(permissionContext.roles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only delete messages from members below your highest role' } }));
      return;
    }
  }

  const attachmentMap = await getMessageAttachments([message.id]);
  const attachments = attachmentMap[message.id] || [];

  try {
    for (const attachment of attachments) {
      await deleteStoredMessageAttachment(channelId, attachment);
    }
  } catch (error) {
    console.error('Failed to delete stored message attachment:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete message attachment' } }));
    return;
  }

  try {
    for (const attachment of attachments) {
      await deleteMessageAttachmentById(attachment.id);
    }
    await deleteMessageById(message.id);
  } catch (error) {
    console.error('Failed to delete message metadata:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete message' } }));
    return;
  }

  connectionManager.broadcastToAuthenticated({
    type: 'message_deleted',
    payload: {
      channel_id: channelId,
      message_id: message.id
    }
  });

  client.ws.send(JSON.stringify({
    type: 'message_delete_success',
    payload: {
      channel_id: channelId,
      message_id: message.id
    }
  }));
};

export const handleClientDisconnect = (client: ClientConnection) => {
  disconnectInbox(client);
  if (!client.userId) return;

  for (const channel_id of driveParticipants.channelsFor(client)) {
    handleLeaveVoiceChannel(client, { channel_id }, { keepTrackRuns: true }).catch(console.error);
    driveParticipants.leave(channel_id, client);
  }
  // A dropped connection keeps in-progress recordings alive; only an explicit leave stops them
  // so the driver can keep recording through a short outage and upload once reconnected.

  for (const [channel_id, room] of rooms.entries()) {
    if (room.type === 'drive') continue;
    const peer = room.peers.get(client.userId);
    if (peer && (!peer.ownerClient || peer.ownerClient === client)) {
      handleLeaveVoiceChannel(client, { channel_id }).catch(console.error);
    }
  }

  // Broadcast to others that this user is offline, only if they have no other active connections
  if (!connectionManager.isUserOnline(client.userId, client)) {
    void broadcastPresenceUpdate(client.userId);
  }
};

const handleJoinVoiceChannel = async (
  client: ClientConnection,
  payload: { channel_id: string, isMuted?: boolean, isDeafened?: boolean, takeover?: boolean }
) => {
  const userId = client.userId;
  if (!userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channel_id) return;
  if (client.pendingVoiceJoinChannelId === channel_id) return;
  client.pendingVoiceJoinChannelId = channel_id;
  const isMuted = payload?.isMuted ?? false;
  const isDeafened = payload?.isDeafened ?? false;
  const takeover = payload?.takeover ?? false;

  try {
    const user = await getUserById(userId);
    if (!user || client.ws.readyState !== 1) return;
    const resolvedJoiner = await getResolvedUser(user.id);
    const avatarUrl = resolvedJoiner?.avatar_url || user.avatar_url;
    const driverAvatarUrl = resolvedJoiner?.driver_avatar_url || user.driver_avatar_url;
    // Validate immediately before admission so deletion or identity changes during lookups cannot create a stale room.
    const channel = await getChannelById(channel_id);
    if (client.ws.readyState !== 1 || client.userId !== userId) return;
    if (!channel || (channel.type !== 'voice' && channel.type !== 'drive')) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Voice or drive channel not found' } }));
      return;
    }

    // Keep the room alive while a join is still acquiring it, so a concurrent leave/abort
    // cannot close the router out from under this join.
    beginPendingRoomJoin(channel_id);
    let pendingRoomJoinReserved = true;
    const releasePendingRoomJoin = () => {
      if (!pendingRoomJoinReserved) return;
      pendingRoomJoinReserved = false;
      endPendingRoomJoin(channel_id);
    };

    let room: Room | undefined;
    let driveAdmittedByThisJoin = false;
    let activePeer: Peer | undefined;

    const abortJoin = (peerToRemove?: Peer) => {
      releasePendingRoomJoin();
      if (channel.type === 'drive' && driveAdmittedByThisJoin && driveParticipants.owns(channel_id, client)) {
        driveParticipants.leave(channel_id, client);
      }
      driveAdmittedByThisJoin = false;
      if (room && peerToRemove
        && room.peers.get(userId) === peerToRemove
        && (!peerToRemove.ownerClient || peerToRemove.ownerClient === client)) {
        for (const transport of Array.from(peerToRemove.transports.values())) {
          try {
            if (typeof transport.close === 'function') transport.close();
          } catch (error) {
            console.warn('[WebRTC][server] Failed to close transport during aborted join', { channel_id, userId, error });
          }
        }
        room.peers.delete(userId);
        reconcileAllProducerActiveLayers(room);
        removeVoiceClientStats(channel_id, userId);
        connectionManager.broadcastToAuthenticated({
          type: 'user_left_voice',
          payload: { channel_id, user_id: userId }
        });
      }
      if (room) cleanupRoomIfEmpty(channel_id, room);
    };

    try {
      room = await getOrCreateRoom(channel_id);
      room.type = channel.type;

      // Re-validate after room acquisition in case the channel was deleted or changed while creating the router.
      const currentChannel = await getChannelById(channel_id);
      if (client.ws.readyState !== 1 || client.userId !== userId) {
        abortJoin();
        return;
      }
      if (!currentChannel || (currentChannel.type !== 'voice' && currentChannel.type !== 'drive') || currentChannel.type !== channel.type) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Voice or drive channel not found' } }));
        abortJoin();
        return;
      }
      if (client.ws.readyState !== 1 || client.userId !== userId) {
        abortJoin();
        return;
      }

      const oldOwner = room.peers.get(userId)?.ownerClient;
      if (oldOwner && oldOwner !== client) {
        const notice = JSON.stringify({ type: 'voice_session_taken_over', payload: { channel_id } });
        if (takeover !== true) {
          if (payload.takeover === false) client.ws.send(notice);
          else client.ws.send(JSON.stringify({ type: 'error', payload: {
            message: `${channel.type === 'drive' ? 'Drive' : 'Voice'} channel already joined on another connection`
          } }));
          abortJoin();
          return;
        }

        // The pending join keeps the router alive. Leave and replace the peer without yielding.
        leaveVoiceRoom(oldOwner, { channel_id });
        try {
          if (oldOwner.ws.readyState === 1) oldOwner.ws.send(notice);
        } catch (error) {
          console.warn('[WebRTC][server] Failed to notify previous voice owner about takeover', { channel_id, userId, error });
        }
      }
      if (channel.type === 'drive') {
        try {
          driveParticipants.admit(channel_id, client);
          driveAdmittedByThisJoin = true;
        } catch (error) {
          if (client.ws.readyState === 1) {
            client.ws.send(JSON.stringify({ type: 'error', payload: { message: (error as Error).message } }));
          }
          abortJoin();
          return;
        }
      }
      if (client.ws.readyState !== 1 || client.userId !== userId) {
        abortJoin();
        return;
      }

      const peer = getPeer(room, userId);
      activePeer = peer;
      peer.ownerClient = client;
      peer.isMuted = isMuted;
      peer.isDeafened = isDeafened;

      const isJoinStillCurrent = () => client.ws.readyState === 1
        && client.userId === userId
        && isRoomPeerOwned(room as Room, client, peer)
        && room?.peers.get(userId) === peer
        && rooms.get(channel_id) === room
        && (channel.type !== 'drive' || driveParticipants.owns(channel_id, client));

      type VoiceJoinedUser = {
        id: string;
        username: string;
        avatar_url: string | null | undefined;
        driver_avatar_url?: string | null;
        isMuted: boolean | undefined;
        isDeafened: boolean | undefined;
      };
      let users: VoiceJoinedUser[] = [];
      let snapshotStable = false;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!isJoinStillCurrent()) break;
        const peerSnapshot = Array.from(room.peers.entries()).map(([peerUserId, roomPeer]) => ({
          userId: peerUserId,
          peer: roomPeer,
          isMuted: roomPeer.isMuted,
          isDeafened: roomPeer.isDeafened,
          ownerClient: roomPeer.ownerClient
        }));
        const fetchedUsers: VoiceJoinedUser[] = [];
        for (const entry of peerSnapshot) {
          const u = await getUserById(entry.userId);
          if (u) {
            const resolvedPeerUser = await getResolvedUser(u.id);
            fetchedUsers.push({
              id: u.id,
              username: u.username,
              avatar_url: resolvedPeerUser?.avatar_url || u.avatar_url,
              driver_avatar_url: resolvedPeerUser?.driver_avatar_url || u.driver_avatar_url,
              isMuted: entry.isMuted,
              isDeafened: entry.isDeafened
            });
          }
        }
        const unchanged = room.peers.size === peerSnapshot.length && peerSnapshot.every((entry) => {
          const currentPeer = (room as Room).peers.get(entry.userId);
          if (!currentPeer || currentPeer !== entry.peer) return false;
          return currentPeer.isMuted === entry.isMuted
            && currentPeer.isDeafened === entry.isDeafened
            && currentPeer.ownerClient === entry.ownerClient;
        });
        if (unchanged) {
          users = fetchedUsers;
          snapshotStable = true;
          break;
        }
      }

      if (!snapshotStable || !isJoinStillCurrent()) {
        abortJoin(peer);
        return;
      }

      // Call-start detection (idempotent): callStartedAt is null ONLY when this is the first member of an empty channel.
      // Re-joins by an existing member, or additional members joining an active call, leave it untouched (timer persists).
      let callJustStarted = false;
      if (room.callStartedAt == null) {
        room.callStartedAt = Date.now();
        callJustStarted = true;
      }

      // Notify all authenticated users
      connectionManager.broadcastToAuthenticated({
        type: 'user_joined_voice',
        payload: {
          channel_id,
          user: { id: user.id, username: user.username, avatar_url: avatarUrl, driver_avatar_url: driverAvatarUrl, isMuted: peer.isMuted, isDeafened: peer.isDeafened }
        }
      });

      if (callJustStarted) {
        connectionManager.broadcastToAuthenticated({
          type: 'voice_call_started',
          payload: { channel_id, started_at: room.callStartedAt }
        });
      }

      client.ws.send(JSON.stringify({
        type: 'voice_channel_joined',
        payload: {
          channel_id,
          rtpCapabilities: room.router.rtpCapabilities,
          users,
          started_at: room.callStartedAt
        }
      }));
      if (channel.type === 'drive') driveParticipants.snapshot(channel_id, client);
      if (channel.type === 'drive') {
        void broadcastActiveRuns(channel_id).catch(console.error);
        // Rejoining after an outage re-syncs the recording session: an expired run stops it, an active
        // run keeps the session (and its three-minute cap) running.
        void driveTracksStore.getActiveRuns(channel_id, client.userId)
          .then((runs) => trackRecordings.reconcile(channel_id, client.userId as string, runs))
          .catch(console.error);
      }
    } catch (error) {
      if (room) abortJoin(activePeer);
      throw error;
    } finally {
      releasePendingRoomJoin();
      if (room && room.peers.size === 0 && getPendingRoomJoinCount(channel_id) === 0) {
        cleanupRoomIfEmpty(channel_id, room);
      }
    }
  } finally {
    if (client.pendingVoiceJoinChannelId === channel_id) {
      client.pendingVoiceJoinChannelId = null;
    }
  }
};

const handleCreateWebRtcTransport = async (client: ClientConnection, payload: { channel_id: string, direction: 'send' | 'recv' }) => {
  if (!client.userId) return;
  const { channel_id, direction } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][transport] create_webrtc_transport ignored: room not found', {
      userId: client.userId,
      channel_id,
      direction,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][transport] create_webrtc_transport ignored: peer not owned', {
      userId: client.userId,
      channel_id,
      direction,
    });
    return;
  }
  const iceConfig = getClientIceConfig();
  let transport;
  try {
    transport = await createWebRtcTransport(room.router, {
      channel_id,
      userId: client.userId,
      direction,
    });
  } catch (error) {
    console.error('[WebRTC][server][transport] createWebRtcTransport failed', {
      userId: client.userId,
      channel_id,
      direction,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, stage: 'create_transport', message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][transport] closing transport after peer admission changed', {
      userId: client.userId,
      channel_id,
      direction,
      transportId: transport.id,
    });
    try {
      if (typeof transport.close === 'function') transport.close();
    } catch (error) {
      console.warn('[WebRTC][server][transport] Failed to close stale transport', { channel_id, transportId: transport.id, error });
    }
    return;
  }
  
  peer.transports.set(transport.id, transport);
  peer.transportDirections.set(transport.id, direction);
  transport.observer?.on('close', () => {
    peer.transports.delete(transport.id);
    peer.transportDirections.delete(transport.id);
    if (direction === 'recv') {
      for (const owner of room.peers.values()) {
        for (const [source, offer] of owner.offers ?? []) {
          if (offer.viewers.get(peer) === transport.id) setViewer(room, owner, source, peer, false);
        }
      }
    } else {
      for (const [source, offer] of peer.offers ?? []) {
        if (offer.transportId !== transport.id) continue;
        peer.offers?.delete(source);
        for (const viewer of room.peers.values()) {
          if (viewer !== peer) sendOffer(room, peer, viewer, source, offer.id, false);
        }
      }
    }
  });

  client.ws.send(JSON.stringify({
    type: 'webrtc_transport_created',
    payload: {
      channel_id,
      direction,
      transportOptions: {
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
      },
      ...iceConfig
    }
  }));
};

const handleConnectWebRtcTransport = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, dtlsParameters: any }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, dtlsParameters } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][transport] connect ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.connect !== 'function') {
    console.warn('[WebRTC][server][transport] connect ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      peerTransports: Array.from(peer.transports.keys()),
    });
    return;
  }


  try {
    await transport.connect({ dtlsParameters });
  } catch (error) {
    console.error('[WebRTC][server][transport] mediasoup transport.connect failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      iceState: transport.iceState,
      dtlsState: transport.dtlsState,
      selectedTuple: transport.iceSelectedTuple ?? null,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'connect_transport', message: (error as Error).message }
    }));
    return;
  }

  if (!isRoomPeerOwned(room, client, peer) || peer.transports.get(transport_id) !== transport) return;
  client.ws.send(JSON.stringify({
    type: 'webrtc_transport_connected',
    payload: { channel_id, transport_id }
  }));
};

const sendOffer = (room: Room, owner: Peer, viewer: Peer, source: string, id: string, available: boolean) => {
  viewer.ownerClient?.ws.send(JSON.stringify({ type: 'media_offer', payload: {
    channel_id: room.id, user_id: owner.id, source, offer_id: id, available
  } }));
};

const setViewer = (room: Room, owner: Peer, source: string, viewer: Peer, enabled: boolean, transportId = '') => {
  const offer = owner.offers?.get(source);
  if (!offer || owner === viewer || offer.viewers.has(viewer) === enabled) return;
  if (enabled) offer.viewers.set(viewer, transportId);
  else offer.viewers.delete(viewer);
  if (offer.viewers.size === (enabled ? 1 : 0)) {
    owner.ownerClient?.ws.send(JSON.stringify({ type: 'media_demand', payload: {
      channel_id: room.id, source, offer_id: offer.id, enabled
    } }));
  }
  if (!enabled) return;
  for (const producer of owner.producers.values()) {
    if (producer.closed || producer.appData.offerId !== offer.id || producer.appData.source !== source) continue;
    viewer.ownerClient?.ws.send(JSON.stringify({ type: 'new_producer', payload: {
      channel_id: room.id, producer_id: producer.id, user_id: owner.id, kind: producer.kind, source, offer_id: offer.id
    } }));
  }
};

const handleMediaInterest = async (client: ClientConnection, type: string, payload: any) => {
  const { channel_id, source, offer_id, transport_id } = payload;
  const room = rooms.get(channel_id);
  const peer = client.userId && room?.peers.get(client.userId);
  if (!room || !peer || !isRoomPeerOwned(room, client, peer)) return;
  if (!['camera', 'screen', 'screen-audio', 'mic'].includes(source)
    || typeof offer_id !== 'string' || !offer_id || offer_id.length > 100
    || (room.type === 'drive' && source.startsWith('screen'))) return;
  if (type === 'media_subscription') {
    const owner = room.peers.get(payload.user_id);
    if (!owner || owner.offers?.get(source)?.id !== offer_id) return;
    if (payload.enabled && peer.transportDirections.get(transport_id) !== 'recv') return;
    setViewer(room, owner, source, peer, payload.enabled === true, transport_id);
    return;
  }
  peer.offers ??= new Map();
  if (payload.available === true) {
    if (peer.transportDirections.get(transport_id) !== 'send' || peer.offers.has(source)) return;
    peer.offers.set(source, { id: offer_id, transportId: transport_id, viewers: new Map() });
  } else {
    if (peer.offers.get(source)?.id !== offer_id) return;
    peer.offers.delete(source);
  }
  for (const viewer of room.peers.values()) {
    if (peer !== viewer) sendOffer(room, peer, viewer, source, offer_id, payload.available === true);
  }
  if (source === 'camera' && room.type === 'drive') {
    const runs = await driveTracksStore.getActiveRuns(channel_id, peer.id).catch(() => []);
    if (isRoomPeerOwned(room, client, peer)) trackRecordings.sync(channel_id, peer.id, runs);
  }
};

const handleProduce = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, kind: any, rtpParameters: any, source?: MediaSource, simulcast?: unknown, request_id?: string, offer_id?: string }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, kind, rtpParameters, source = 'mic', request_id } = payload;
  const normalizedSource: MediaSource = normalizeMediaSource(source, kind);
  const simulcast = sanitizeSimulcastVideoInfo(payload.simulcast);
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][producer] produce ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.produce !== 'function') {
    console.warn('[WebRTC][server][producer] produce ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source,
      peerTransports: Array.from(peer.transports.keys()),
    });
    return;
  }


  const offer = peer.offers?.get(normalizedSource);
  if ((offer || payload.offer_id) && (!offer || offer.id !== payload.offer_id || offer.transportId !== transport_id || !offer.viewers.size)) {
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, stage: 'produce', request_id, message: 'No active subscription' } }));
    return;
  }
  let producer;
  try {
    producer = await transport.produce({
      kind,
      rtpParameters,
      appData: {
        source: normalizedSource,
        userId: client.userId,
        ...(offer ? { offerId: offer.id } : {}),
        ...(simulcast ? { simulcast } : {})
      }
    });
  } catch (error) {
    console.error('[WebRTC][server][producer] transport.produce failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      kind,
      source: normalizedSource,
      transportIceState: transport.iceState,
      transportDtlsState: transport.dtlsState,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'produce', kind, source: normalizedSource, request_id, message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][producer] closing producer after peer admission changed', {
      userId: client.userId,
      channel_id,
      producerId: producer.id,
    });
    try {
      if (typeof producer.close === 'function') producer.close();
    } catch (error) {
      console.warn('[WebRTC][server][producer] Failed to close stale producer', { channel_id, producerId: producer.id, error });
    }
    return;
  }
  peer.producers.set(producer.id, producer);
  const cleanupProduced = () => {
    if (peer.producers.get(producer.id) === producer) peer.producers.delete(producer.id);
    try {
      if (typeof producer.close === 'function') producer.close();
    } catch (error) {
      console.warn('[WebRTC][server][producer] Failed to close stale producer', { channel_id, producerId: producer.id, error });
    }
  };

  const producerContext = {
    userId: client.userId,
    channel_id,
    producerId: producer.id,
    kind: producer.kind,
    source: normalizedSource,
    transport_id,
  };
  if (typeof producer.on === 'function') {
    producer.on('score', (scores) => {
    });
    producer.on('videoorientationchange', (orientation) => {
    });
    producer.on('transportclose', () => {
      peer.producers.delete(producer.id);
    });
  }
  if (typeof producer.observer?.on === 'function') {
    producer.observer.on('pause', () => {
    });
    producer.observer.on('resume', () => {
    });
    producer.observer.on('close', () => {
    });
  }

  // Voice mute/deafen flags should only gate microphone producers.
  // Screen-share audio must continue to flow so viewers can hear shared system audio,
  // and screen/camera video must not be paused by voice-state flags.
  if (normalizedSource === 'mic' && (peer.isMuted || peer.isDeafened) && typeof producer.pause === 'function') {
    try {
      await producer.pause();
    } catch (error) {
      console.error('[WebRTC][server][producer] producer.pause failed', {
        userId: client.userId,
        channel_id,
        producerId: producer.id,
        source: normalizedSource,
        error,
      });
      cleanupProduced();
      if (client.ws.readyState === 1) {
        client.ws.send(JSON.stringify({
          type: 'webrtc_error',
          payload: {
            channel_id,
            stage: 'produce',
            producer_id: producer.id,
            source: normalizedSource,
            kind: producer.kind ?? kind,
            request_id: request_id ?? null,
            message: error instanceof Error ? error.message : 'Failed to pause producer'
          }
        }));
      }
      return;
    }
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    cleanupProduced();
    return;
  }

  if (!offer && normalizedSource === 'camera' && room.type === 'drive') {
    // A camera turned on mid-run should begin recording for the driver's timed run.
    const runs = await driveTracksStore.getActiveRuns(channel_id, client.userId).catch(() => []);
    if (!isRoomPeerOwned(room, client, peer)) {
      cleanupProduced();
      return;
    }
    trackRecordings.sync(channel_id, client.userId, runs);
  }


  if (offer && (peer.offers?.get(normalizedSource) !== offer || !offer.viewers.size)) {
    cleanupProduced();
    client.ws.send(JSON.stringify({ type: 'webrtc_error', payload: { channel_id, stage: 'produce', request_id, message: 'Subscription ended' } }));
    return;
  }
  client.ws.send(JSON.stringify({
    type: 'produced',
    payload: { channel_id, id: producer.id, source: normalizedSource, request_id: request_id || null }
  }));

  // Broadcast new producer to others
  for (const [otherPeerId] of room.peers) {
    if (otherPeerId !== client.userId && (!offer || offer.viewers.has(room.peers.get(otherPeerId)!))) {
      connectionManager.sendToUser(otherPeerId, {
        type: 'new_producer',
        payload: {
          channel_id,
          producer_id: producer.id,
          user_id: client.userId,
          kind: producer.kind,
          source: normalizedSource,
          offer_id: offer?.id
        }
      });
    }
  }

  // Initially nobody consumes this video yet; let the producer turn its encodings off until a
  // consumer actually requests a layer.
  reconcileProducerActiveLayers(room, producer);
};

const handleCloseProducer = async (client: ClientConnection, payload: { channel_id: string, producer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, producer_id } = payload;
  if (!channel_id || !producer_id) return;

  const room = rooms.get(channel_id);
  if (!room) return;

  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;

  const producer = peer.producers.get(producer_id);
  if (!producer) return;

  const producerSource = (producer.appData as { source?: unknown } | undefined)?.source;
  const source: MediaSource = normalizeMediaSource(producerSource, producer.kind);


  try {
    if (typeof producer.close === 'function') producer.close();
  } catch (error) {
    console.warn('[WebRTC][server][producer] producer.close failed', { channel_id, producer_id, error });
  }
  peer.producers.delete(producer_id);

  connectionManager.broadcastToAuthenticated({
    type: 'producer_closed',
    payload: {
      channel_id,
      producer_id,
      user_id: client.userId,
      kind: producer.kind,
      source
    }
  });

  if (!producer.appData?.offerId && source === 'camera' && room.type === 'drive') {
    // Turning the camera off ends any in-progress recording for this driver's active run.
    const runs = await driveTracksStore.getActiveRuns(channel_id, client.userId).catch(() => []);
    if (!isRoomPeerOwned(room, client, peer)) return;
    trackRecordings.sync(channel_id, client.userId, runs);
  }
};

const handleConsume = async (client: ClientConnection, payload: { channel_id: string, transport_id: string, producer_id: string, rtpCapabilities: any, request_id?: string }) => {
  if (!client.userId) return;
  const { channel_id, transport_id, producer_id, rtpCapabilities, request_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] consume ignored: room not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
    });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const transport = peer.transports.get(transport_id);
  if (!transport || typeof transport.consume !== 'function') {
    console.warn('[WebRTC][server][consumer] consume ignored: transport not found', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      peerTransports: Array.from(peer.transports.keys()),
    });
    return;
  }

  const canConsume = room.router.canConsume({ producerId: producer_id, rtpCapabilities });
  if (!canConsume) {
    console.error('[WebRTC][server][consumer] Cannot consume', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      roomPeers: Array.from(room.peers.keys()),
      transportIceState: transport.iceState,
      transportDtlsState: transport.dtlsState,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: {
        channel_id,
        producer_id,
        stage: 'consume',
        request_id: request_id || null,
        message: 'Cannot consume producer with current RTP capabilities'
      }
    }));
    return;
  }

  const producer = Array.from(room.peers.values())
    .map((roomPeer) => roomPeer.producers.get(producer_id))
    .find((roomProducer): roomProducer is NonNullable<typeof roomProducer> => roomProducer !== undefined);


  let consumer;
  try {
    consumer = await transport.consume({
      producerId: producer_id,
      rtpCapabilities,
      paused: true,
    });
  } catch (error) {
    console.error('[WebRTC][server][consumer] transport.consume failed', {
      userId: client.userId,
      channel_id,
      transport_id,
      producer_id,
      error,
    });
    client.ws.send(JSON.stringify({
      type: 'webrtc_error',
      payload: { channel_id, transport_id, stage: 'consume', producer_id, message: (error as Error).message }
    }));
    return;
  }
  if (!isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] closing consumer after peer admission changed', {
      userId: client.userId,
      channel_id,
      consumerId: consumer.id,
    });
    try {
      if (typeof consumer.close === 'function') consumer.close();
    } catch (error) {
      console.warn('[WebRTC][server][consumer] Failed to close stale consumer', { channel_id, consumerId: consumer.id, error });
    }
    return;
  }

  const producerSource = (producer?.appData as { source?: unknown } | undefined)?.source;
  const source: MediaSource = normalizeMediaSource(producerSource, consumer.kind);
  const simulcast = getProducerSimulcastInfo(producer);

  peer.consumers.set(consumer.id, consumer);
  const consumedProducerId = consumer.producerId || producer_id;
  const removeConsumer = () => {
    if (peer.consumers.get(consumer.id) === consumer) peer.consumers.delete(consumer.id);
    const currentProducer = findRoomProducer(room, consumedProducerId);
    if (currentProducer) reconcileProducerActiveLayers(room, currentProducer);
  };

  const consumerContext = {
    userId: client.userId,
    channel_id,
    consumerId: consumer.id,
    producerId: producer_id,
    kind: consumer.kind,
    source,
    transport_id,
  };
  if (typeof consumer.on === 'function') {
    consumer.on('score', (score) => {
    });
    consumer.on('layerschange', (layers) => {
      if (client.ws.readyState !== 1) return;
      client.ws.send(JSON.stringify({
        type: 'consumer_layers_changed',
        payload: {
          channel_id,
          consumer_id: consumer.id,
          layers: layers ?? null
        }
      }));
    });
    consumer.on('producerpause', () => {
    });
    consumer.on('producerresume', () => {
    });
    consumer.on('producerclose', () => {
      removeConsumer();
    });
    consumer.on('transportclose', () => {
      removeConsumer();
    });
  }
  if (typeof consumer.observer?.on === 'function') {
    consumer.observer.on('pause', () => {
    });
    consumer.observer.on('resume', () => {
    });
    consumer.observer.on('close', () => {
      removeConsumer();
    });
  }


  client.ws.send(JSON.stringify({
    type: 'consumed',
    payload: {
      channel_id,
      producer_id,
      id: consumer.id,
      kind: consumer.kind,
      source,
      rtpParameters: consumer.rtpParameters,
      type: consumer.type,
      producerPaused: consumer.producerPaused,
      simulcast,
      preferredLayers: consumer.preferredLayers ?? null,
      currentLayers: consumer.currentLayers ?? null
    }
  }));
};

const handleResumeConsumer = async (client: ClientConnection, payload: { channel_id: string, consumer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, consumer_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] resume ignored: room not found', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] resume ignored: peer not owned', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) {
    console.warn('[WebRTC][server][consumer] resume ignored: consumer not found', {
      userId: client.userId,
      channel_id,
      consumer_id,
      peerConsumers: Array.from(peer.consumers.keys()),
    });
    return;
  }
  if (typeof consumer.resume !== 'function') return;

  try {
    await consumer.resume();
  } catch (error) {
    console.error('[WebRTC][server][consumer] consumer.resume failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  const producer = findRoomProducer(room, consumer.producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const handlePauseConsumer = async (client: ClientConnection, payload: { channel_id: string, consumer_id: string }) => {
  if (!client.userId) return;
  const { channel_id, consumer_id } = payload;

  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][consumer] pause ignored: room not found', { userId: client.userId, channel_id, consumer_id });
    return;
  }

  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][consumer] pause ignored: peer not owned', { userId: client.userId, channel_id, consumer_id });
    return;
  }
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) {
    console.warn('[WebRTC][server][consumer] pause ignored: consumer not found', {
      userId: client.userId,
      channel_id,
      consumer_id,
      peerConsumers: Array.from(peer.consumers.keys()),
    });
    return;
  }
  if (typeof consumer.pause !== 'function') return;

  try {
    await consumer.pause();
  } catch (error) {
    console.error('[WebRTC][server][consumer] consumer.pause failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  const producer = findRoomProducer(room, consumer.producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const findRoomProducer = (room: any, producerId: string) => {
  for (const roomPeer of room.peers.values()) {
    const producer = roomPeer.producers.get(producerId);
    if (producer) return producer;
  }
  return undefined;
};

const sameSpatialLayerList = (left: unknown, right: number[]): boolean => (
  Array.isArray(left)
  && left.length === right.length
  && left.every((value, index) => value === right[index])
);

const reconcileProducerActiveLayers = (room: any, producer: any) => {
  if (!room || !producer || producer.closed) return;
  if (producer.kind !== 'video' || producer.type !== 'simulcast') return;
  const info = getProducerSimulcastInfo(producer);
  if (!info || info.spatialLayers <= 1) return;

  const consumers: any[] = [];
  for (const roomPeer of room.peers.values()) {
    for (const consumer of roomPeer.consumers.values()) {
      consumers.push(consumer);
    }
  }
  const activeSpatialLayers = computeRequiredSpatialLayers(
    producer.id,
    info.spatialLayers - 1,
    consumers
  );
  const producerAppData = (producer.appData ?? {}) as Record<string, unknown>;
  if (sameSpatialLayerList(producerAppData.activeSpatialLayers, activeSpatialLayers)) {
    return;
  }
  producer.appData = {
    ...producerAppData,
    activeSpatialLayers
  };
  const ownerId = typeof producerAppData.userId === 'string' ? producerAppData.userId : null;
  if (!ownerId) return;
  connectionManager.sendToUser(ownerId, {
    type: 'producer_active_layers',
    payload: {
      channel_id: room.id,
      producer_id: producer.id,
      spatial_layers: activeSpatialLayers
    }
  });
};

const reconcileAllProducerActiveLayers = (room: any) => {
  for (const owner of (room as Room).peers.values()) {
    for (const [source, offer] of owner.offers ?? []) {
      for (const viewer of offer.viewers.keys()) {
        if (room.peers.get(viewer.id) !== viewer) setViewer(room, owner, source, viewer, false);
      }
    }
  }
  for (const roomPeer of room.peers.values()) {
    for (const producer of roomPeer.producers.values()) {
      reconcileProducerActiveLayers(room, producer);
    }
  }
};

const handleCloseConsumer = (
  client: ClientConnection,
  payload: { channel_id?: unknown, consumer_id?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const consumer_id = typeof payload?.consumer_id === 'string' ? payload.consumer_id : '';
  if (!channel_id || !consumer_id) return;
  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer) return;
  const producerId = consumer.producerId;
  try {
    if (!consumer.closed && typeof consumer.close === 'function') consumer.close();
  } catch (error) {
    console.warn('[WebRTC][server][consumer] consumer.close failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: producerId,
      error,
    });
  }
  peer?.consumers.delete(consumer_id);
  const producer = findRoomProducer(room, producerId);
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const handleSetPreferredLayers = async (
  client: ClientConnection,
  payload: { channel_id?: unknown, consumer_id?: unknown, spatial_layer?: unknown, temporal_layer?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const consumer_id = typeof payload?.consumer_id === 'string' ? payload.consumer_id : '';
  const spatialLayer = typeof payload?.spatial_layer === 'number' ? payload.spatial_layer : Number(payload?.spatial_layer);
  if (!channel_id || !consumer_id || !Number.isFinite(spatialLayer)) return;

  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const consumer = peer.consumers.get(consumer_id);
  if (!consumer || consumer.kind !== 'video' || consumer.type !== 'simulcast') return;

  const producer = findRoomProducer(room, consumer.producerId);
  const simulcast = getProducerSimulcastInfo(producer);
  const rawTemporalLayer = payload?.temporal_layer;
  const temporalLayer = typeof rawTemporalLayer === 'number' && Number.isFinite(rawTemporalLayer)
    ? rawTemporalLayer
    : undefined;
  const preferredLayers = clampPreferredVideoLayers(simulcast, spatialLayer, temporalLayer);
  if (typeof consumer.setPreferredLayers !== 'function') return;

  try {
    await consumer.setPreferredLayers(preferredLayers);
  } catch (error) {
    console.warn('[WebRTC][server][consumer] setPreferredLayers failed', {
      userId: client.userId,
      channel_id,
      consumer_id,
      producer_id: consumer.producerId,
      preferredLayers,
      error,
    });
    return;
  }
  if (!isRoomPeerOwned(room, client, peer) || peer.consumers.get(consumer_id) !== consumer) return;
  if (producer) reconcileProducerActiveLayers(room, producer);
};

const handleUpdateProducerSimulcast = (
  client: ClientConnection,
  payload: { channel_id?: unknown, producer_id?: unknown, simulcast?: unknown }
) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const producer_id = typeof payload?.producer_id === 'string' ? payload.producer_id : '';
  if (!channel_id || !producer_id) return;

  const room = rooms.get(channel_id);
  if (!room) return;
  const peer = room.peers.get(client.userId);
  if (!peer || !isRoomPeerOwned(room, client, peer)) return;
  const producer = peer?.producers.get(producer_id);
  if (!producer || producer.kind !== 'video') return;

  const simulcast = sanitizeSimulcastVideoInfo(payload.simulcast);
  if (!simulcast) return;
  const existingSimulcast = sanitizeSimulcastVideoInfo(
    (producer.appData as Record<string, unknown> | undefined)?.simulcast
  );
  if (existingSimulcast) {
    // Temporal layer count is fixed by the producer's scalabilityMode until renegotiation.
    simulcast.temporalLayers = existingSimulcast.temporalLayers;
  }

  producer.appData = {
    ...(producer.appData as Record<string, unknown> | undefined),
    simulcast
  };

  for (const otherPeerId of room.peers.keys()) {
    if (otherPeerId === client.userId) continue;
    connectionManager.sendToUser(otherPeerId, {
      type: 'producer_simulcast_updated',
      payload: {
        channel_id,
        producer_id,
        simulcast
      }
    });
  }
};

const handleLeaveVoiceChannel = async (client: ClientConnection, payload: { channel_id: string }, options?: { keepTrackRuns?: boolean }) =>
  leaveVoiceRoom(client, payload, options);

const leaveVoiceRoom = (client: ClientConnection, payload: { channel_id: string }, options: { keepTrackRuns?: boolean } = {}) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    removeVoiceClientStats(channel_id, client.userId);
    clearVoiceChannelStats(channel_id);
    driveParticipants.leave(channel_id, client);
    // Keep the recording session across a dropped connection; stop it on an explicit leave.
    if (!options.keepTrackRuns) {
      trackRecordings.shutdownDriver(channel_id, client.userId);
      void endDriveTrackRun(channel_id, client.userId).catch(console.error);
    }
    return;
  }
  if (room.type === 'drive') {
    if (!driveParticipants.owns(channel_id, client)) return;
    driveParticipants.leave(channel_id, client);
    // A dropped connection keeps runs and recordings alive so short outages do not lose them.
    if (!options.keepTrackRuns) {
      trackRecordings.shutdownDriver(channel_id, client.userId);
      void endDriveTrackRun(channel_id, client.userId).catch(console.error);
    }
  } else {
    const existingPeer = room.peers.get(client.userId);
    if (!existingPeer) return;
    if (existingPeer.ownerClient && existingPeer.ownerClient !== client) return;
  }
  
  const peer = room.peers.get(client.userId);
  if (peer) {
    for (const transport of Array.from(peer.transports.values())) {
      try {
        if (typeof transport.close === 'function') transport.close();
      } catch (error) {
        console.warn('[WebRTC][server] Failed to close transport on leave', { channel_id, userId: client.userId, error });
      }
    }
    room.peers.delete(client.userId);
    reconcileAllProducerActiveLayers(room);
  }
  removeVoiceClientStats(channel_id, client.userId);

  // Notify all authenticated users
  connectionManager.broadcastToAuthenticated({
    type: 'user_left_voice',
    payload: { channel_id, user_id: client.userId }
  });

  if (room.peers.size === 0 && getPendingRoomJoinCount(channel_id) === 0) {
    cleanupRoomIfEmpty(channel_id, room);
  }
};

const handleGetProducers = async (client: ClientConnection, payload: { channel_id: string }) => {
  if (!client.userId) return;
  const { channel_id } = payload;
  
  const room = rooms.get(channel_id);
  if (!room) {
    console.warn('[WebRTC][server][voice] get_producers ignored: room not found', {
      userId: client.userId,
      channel_id,
    });
    return;
  }
  const clientPeer = room.peers.get(client.userId);
  if (!clientPeer || !isRoomPeerOwned(room, client, clientPeer)) return;
  
  let sentCount = 0;
  for (const [peerId, peer] of room.peers) {
    if (peerId !== client.userId) {
      for (const [source, offer] of peer.offers ?? []) sendOffer(room, peer, clientPeer, source, offer.id, true);
      for (const [producerId, producer] of peer.producers) {
        if (producer.appData?.offerId) continue;
        sentCount += 1;
        client.ws.send(JSON.stringify({
          type: 'new_producer',
          payload: {
            channel_id,
            producer_id: producerId,
            user_id: peerId,
            kind: producer.kind,
            source: normalizeMediaSource(producer.appData?.source, producer.kind)
          }
        }));
      }
    }
  }
};

const handleVoiceClientStats = (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  const room = rooms.get(channel_id);
  const peer = room?.peers.get(client.userId);
  if (!channel_id || !room || !peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][analytics] voice_client_stats ignored', {
      userId: client.userId,
      channel_id,
      hasRoom: Boolean(room),
      isPeer: room?.peers.has(client.userId) ?? false,
    });
    return;
  }

  const stored = storeVoiceClientStats(channel_id, client.userId, payload);
  if (!stored) {
    console.warn('[WebRTC][server][analytics] voice_client_stats invalid payload', {
      userId: client.userId,
      channel_id,
    });
    return;
  }

};

const handleGetVoiceRoomAnalytics = async (client: ClientConnection, payload: { channel_id?: string }) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';

  const room = rooms.get(channel_id);
  const peer = room?.peers.get(client.userId);
  if (!channel_id || !room || !peer || !isRoomPeerOwned(room, client, peer)) {
    console.warn('[WebRTC][server][analytics] get_voice_room_analytics rejected', {
      userId: client.userId,
      channel_id,
      hasRoom: Boolean(room),
      isPeer: room?.peers.has(client.userId) ?? false,
    });
    client.ws.send(JSON.stringify({
      type: 'voice_room_analytics',
      payload: {
        channel_id,
        generated_at: Date.now(),
        call_started_at: room?.callStartedAt ?? null,
        error: 'not_in_voice_channel',
        summary: {
          participants: 0,
          clients_reporting: 0,
          relayed_participants: 0,
          direct_participants: 0,
          total_out_bitrate_kbps: 0,
          total_in_bitrate_kbps: 0,
          avg_ping_ms: null,
          server_ice_states: {},
          server_dtls_states: {},
          client_connection_states: {},
          total_producers: 0,
          total_consumers: 0,
          audio_streams: 0,
          video_streams: 0,
        },
        participants: [],
      }
    }));
    return;
  }

  try {
    const analytics = await buildVoiceRoomAnalytics(channel_id, room);
    client.ws.send(JSON.stringify({
      type: 'voice_room_analytics',
      payload: analytics,
    }));
  } catch (error) {
    console.error('[WebRTC][server][analytics] buildVoiceRoomAnalytics failed', {
      userId: client.userId,
      channel_id,
      error,
    });
  }
};

const handleSubmitAdminKey = async (client: ClientConnection, payload: { key: string }) => {
  if (!client.userId) return;
  const { key } = payload;
  const adminExists = await hasAdminUser();

  if (adminExists) {
    setAdminKeyEnabled(false);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Bootstrap admin key is disabled' } }));
    return;
  }

  setAdminKeyEnabled(true);

  if (consumeAdminKey(key)) {
    const serverId = await getActiveServerId();
    if (serverId) {
      const roles = await getServerRoles(serverId);
      const adminRoleId = roles.find((role) => role.key === 'admin')?.id;
      if (adminRoleId) {
        await setUserServerRoles(serverId, client.userId, [adminRoleId]);
      } else {
        await updateUserRole(client.userId, 'admin');
      }
    } else {
      await updateUserRole(client.userId, 'admin');
    }
    const user = await getResolvedUser(client.userId);
    client.ws.send(JSON.stringify({
      type: 'role_updated',
      payload: { role: user?.role || 'admin', user }
    }));
    
    // Broadcast user update to all authenticated clients
    await broadcastSerializedUserUpdate(user);
  } else {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid admin key' } }));
  }
};

const handleUpdateServerSettings = async (client: ClientConnection, payload: { serverId: string, title: string, rulesChannelId: string | null, welcomeChannelId: string | null }) => {
  if (!client.userId) return;
  
  const settingsPermissionContext = await requireServerPermission(client, 'manage_server_settings', 'Insufficient permissions to update server settings');
  if (!settingsPermissionContext) {
    return;
  }

  const typedPayload = payload as {
    serverId: string;
    title: string;
    rulesChannelId: string | null;
    welcomeChannelId: string | null;
    iconDataUrl?: string | null;
    removeIcon?: boolean;
    storage?: {
      enabled?: boolean;
      provider?: StorageSettingsProvider;
      providerUrl?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKey?: string;
      secretKey?: string;
      prefix?: string;
      storageType?: 'data_dir' | 's3';
      s3?: {
        provider?: StorageSettingsProvider;
        providerUrl?: string;
        endpoint?: string;
        region?: string;
        bucket?: string;
        accessKey?: string;
        secretKey?: string;
        prefix?: string;
      };
    };
  };

  const { serverId, title, rulesChannelId, welcomeChannelId } = typedPayload;
  
  if (!serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID is required' } }));
    return;
  }

  if (settingsPermissionContext.serverId !== serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server does not match the active server' } }));
    return;
  }

  if (typedPayload.storage && !userHasPermission(settingsPermissionContext.roles, 'manage_storage_settings')) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Insufficient permissions to update storage settings' } }));
    return;
  }

  const normalizedTitle = (title || '').trim();
  if (!normalizedTitle) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server title is required' } }));
    return;
  }

  try {
    const currentServer = await getServer();
    const previousIconPath = currentServer?.id === serverId ? currentServer.iconPath || null : null;
    let currentStorageType: 'data_dir' | 's3' | null = null;
    let normalizedCurrentS3Config: S3StorageConfig | null = null;

    if (typedPayload.storage) {
      const currentStorage = await getServerStorageSettings();
      currentStorageType = currentStorage?.storageType ?? null;
      const currentS3 = currentStorage?.s3 ?? null;
      const rawStorageInput = typedPayload.storage;
      const nestedS3Input = rawStorageInput?.s3;
      const storageInput: StorageSettingsInput = {
        enabled: typeof rawStorageInput?.enabled === 'boolean'
          ? rawStorageInput.enabled
          : rawStorageInput?.storageType === 's3',
        provider: rawStorageInput?.provider ?? nestedS3Input?.provider,
        providerUrl: rawStorageInput?.providerUrl ?? nestedS3Input?.providerUrl,
        endpoint: rawStorageInput?.endpoint ?? nestedS3Input?.endpoint,
        region: rawStorageInput?.region ?? nestedS3Input?.region,
        bucket: rawStorageInput?.bucket ?? nestedS3Input?.bucket,
        accessKey: rawStorageInput?.accessKey ?? nestedS3Input?.accessKey,
        secretKey: rawStorageInput?.secretKey ?? nestedS3Input?.secretKey,
        prefix: rawStorageInput?.prefix ?? nestedS3Input?.prefix
      };

        if (storageInput.enabled) {
          const mergedS3Config = buildMergedS3ConfigFromInput(currentS3, storageInput);
          normalizedCurrentS3Config = mergedS3Config;

          const validation = await validateS3Configuration(mergedS3Config);
        if (!validation.ok) {
          await updateServerStorageLastError({
            serverId,
            storageLastError: validation.message
          });
          client.ws.send(JSON.stringify({
            type: 'error',
            payload: { message: validation.message }
          }));
          return;
        }

        await updateServerStorageMigrationState({
          serverId,
          status: 'running',
          target: 's3',
          total: 0,
          done: 0,
          message: null,
          startedAt: new Date().toISOString()
        });
        await broadcastServerStorageMigrationProgress();
        await broadcastServerStorageSettings();

        try {
          const migrationResult = await runStorageMigration({
            serverId,
            target: 's3',
            sourceS3Config: currentStorageType === 's3' ? normalizeS3Config(currentS3 || {}) : null,
            targetS3Config: mergedS3Config
          });
          await updateServerStorageSettings({
            serverId,
            storageType: 's3',
            storageProvider: mergedS3Config.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
            storageProviderUrl: mergedS3Config.providerUrl || null,
            s3Endpoint: mergedS3Config.endpoint,
            s3Region: mergedS3Config.region,
            s3Bucket: mergedS3Config.bucket,
            s3AccessKey: mergedS3Config.accessKey,
            s3SecretKey: mergedS3Config.secretKey,
            s3Prefix: mergedS3Config.prefix || null,
            storageLastError: null
          });
          await updateServerStorageMigrationState({
            serverId,
            status: 'idle',
            target: null,
            total: migrationResult.progress.total,
            done: migrationResult.progress.done,
            message: null,
            startedAt: null
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();
        } catch (migrationError) {
          const message = migrationError instanceof Error ? migrationError.message : 'Storage migration to S3 failed';
          await updateServerStorageLastError({ serverId, storageLastError: message });
          await updateServerStorageMigrationState({
            serverId,
            status: 'failed',
            target: 's3',
            total: 0,
            done: 0,
            message,
            startedAt: new Date().toISOString()
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();
          throw migrationError;
        }
      } else {
        if (currentStorage?.storageType === 's3') {
          if (!currentS3) {
            client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Current S3 configuration is missing' } }));
            return;
          }

          const currentS3Config = normalizeS3Config(currentS3);
          normalizedCurrentS3Config = currentS3Config;
          await updateServerStorageMigrationState({
            serverId,
            status: 'running',
            target: 'data_dir',
            total: 0,
            done: 0,
            message: null,
            startedAt: new Date().toISOString()
          });
          await broadcastServerStorageMigrationProgress();
          await broadcastServerStorageSettings();

          try {
            const migrationResult = await runStorageMigration({
              serverId,
              target: 'data_dir',
              sourceS3Config: currentS3Config,
              targetS3Config: null
            });
            await updateServerStorageSettings({
              serverId,
              storageType: 'data_dir',
              storageProvider: currentS3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
              storageProviderUrl: currentS3?.providerUrl || null,
              s3Endpoint: currentS3?.endpoint || null,
              s3Region: currentS3?.region || null,
              s3Bucket: currentS3?.bucket || null,
              s3AccessKey: currentS3?.accessKey || null,
              s3SecretKey: currentS3?.secretKey || null,
              s3Prefix: currentS3?.prefix || null,
              storageLastError: null
            });
            await updateServerStorageMigrationState({
              serverId,
              status: 'idle',
              target: null,
              total: migrationResult.progress.total,
              done: migrationResult.progress.done,
              message: null,
              startedAt: null
            });

            const normalizedExistingIconPath = normalizePersistedServerIconPath(serverId, previousIconPath);
            if (currentServer && normalizedExistingIconPath !== previousIconPath) {
              await updateServerSettings(
                serverId,
                currentServer.title || currentServer.name,
                currentServer.rulesChannelId || null,
                currentServer.welcomeChannelId || null,
                normalizedExistingIconPath
              );
            }

            await broadcastServerStorageMigrationProgress();
            await broadcastServerStorageSettings();
          } catch (migrationError) {
            const message = migrationError instanceof Error ? migrationError.message : 'Storage migration to data directory failed';
            await updateServerStorageLastError({ serverId, storageLastError: message });
            await updateServerStorageMigrationState({
              serverId,
              status: 'failed',
              target: 'data_dir',
              total: 0,
              done: 0,
              message,
              startedAt: new Date().toISOString()
            });
            await broadcastServerStorageMigrationProgress();
            await broadcastServerStorageSettings();
            throw migrationError;
          }
        } else {
          await updateServerStorageSettings({
            serverId,
            storageType: 'data_dir',
            storageProvider: currentS3?.provider === 'cloudflare_r2' ? 'cloudflare_r2' : 'generic_s3',
            storageProviderUrl: currentS3?.providerUrl || null,
            s3Endpoint: currentS3?.endpoint || null,
            s3Region: currentS3?.region || null,
            s3Bucket: currentS3?.bucket || null,
            s3AccessKey: currentS3?.accessKey || null,
            s3SecretKey: currentS3?.secretKey || null,
            s3Prefix: currentS3?.prefix || null,
            storageLastError: null
          });
        }
      }
    }

    let nextIconPath: string | null | undefined = undefined;
    if (typedPayload.removeIcon === true) {
      nextIconPath = null;
    } else if (typeof typedPayload.iconDataUrl === 'string' && typedPayload.iconDataUrl.trim()) {
      nextIconPath = await storeServerIcon(serverId, typedPayload.iconDataUrl);
    } else if (typedPayload.storage?.enabled === true && currentStorageType !== 's3' && normalizedCurrentS3Config) {
      nextIconPath = await migrateServerIconToS3IfNeeded({
        serverId,
        currentIconPath: previousIconPath,
        s3Config: normalizedCurrentS3Config
      });
    } else if (previousIconPath) {
      nextIconPath = normalizePersistedServerIconPath(serverId, previousIconPath);
    }

    await updateServerSettings(serverId, normalizedTitle, rulesChannelId, welcomeChannelId, nextIconPath);

    if (typeof nextIconPath !== 'undefined' && previousIconPath && previousIconPath !== nextIconPath) {
      await cleanupServerIconReference(serverId, previousIconPath);
    }

    if (typeof nextIconPath !== 'undefined') {
      const persistedS3Config = await getPersistedS3Config();
      if (persistedS3Config) {
        const activeKey = nextIconPath && nextIconPath.startsWith('s3:')
          ? nextIconPath.slice('s3:'.length).trim()
          : null;
        try {
          await cleanupStaleS3ServerIcons({
            serverId,
            s3Config: persistedS3Config,
            activeKey: activeKey || null
          });
        } catch (error) {
          console.warn('Failed cleaning up stale S3 server icon objects', { serverId, error });
        }
      }
    }

    const updatedServer = await getServer();
    const updatedStorageSettings = await getServerStorageSettings();
    
    connectionManager.broadcastToAuthenticated({
      type: 'server_settings_updated',
      payload: { server: updatedServer }
    });

    connectionManager.broadcastToAuthenticated({
      type: 'SERVER_UPDATED',
      payload: { server: updatedServer }
    });

    client.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: userHasPermission(settingsPermissionContext.roles, 'manage_storage_settings')
        ? buildAdminStorageSettingsPayload(updatedStorageSettings)
        : buildAuthenticatedStorageSettingsPayload(updatedStorageSettings)
    }));
  } catch (error) {
    console.error('Failed to update server settings:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to update server settings' } }));
  }
};

const handleGetServerRoles = async (client: ClientConnection, payload: { serverId?: string }) => {
  if (!client.userId) return;

  const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  if (!serverId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID is required' } }));
    return;
  }

  const activeServerId = await getActiveServerId();
  if (activeServerId && serverId !== activeServerId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server does not match the active server' } }));
    return;
  }

  try {
    await sendServerRoles(client, serverId);
  } catch (error) {
    console.error('Failed to read server roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read server roles' } }));
  }
};

const handleCreateServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; name?: string; color?: string | null; permissions?: unknown; position?: number | null }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to create roles', requestedServerId);
  if (!permissionContext) return;

  const normalizedName = normalizeRoleName(payload?.name);
  const colorProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'color'));
  const normalizedColor = colorProvided ? normalizeRoleColor(payload?.color) : null;
  const permissions = normalizeRolePermissionsInput(payload?.permissions);

  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role name is required' } }));
    return;
  }
  if (colorProvided && payload?.color != null && normalizedColor == null) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role color must be a hex value like #5865f2' } }));
    return;
  }
  if (!canGrantPermissions(permissionContext.roles, permissions)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only grant permissions you already have' } }));
    return;
  }

  const requestedPosition = Number(payload?.position);
  const actingHighestPosition = getHighestRolePosition(permissionContext.roles);
  const isAdminManager = rolesIncludeAdmin(permissionContext.roles);
  const position = Number.isInteger(requestedPosition) && requestedPosition > 0
    ? requestedPosition
    : isAdminManager
      ? undefined
      : actingHighestPosition - 1;

  if (!isAdminManager && (!Number.isFinite(Number(position)) || Number(position) < 1 || Number(position) >= actingHighestPosition)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'New roles must be below your highest role' } }));
    return;
  }

  try {
    const role = await createServerRole({
      serverId: permissionContext.serverId,
      name: normalizedName,
      color: normalizedColor,
      permissions,
      position: position ?? null
    });

    client.ws.send(JSON.stringify({
      type: 'server_role_created',
      payload: { serverId: permissionContext.serverId, role }
    }));
    await broadcastServerRoles(permissionContext.serverId);
  } catch (error) {
    console.error('Failed to create server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to create server role' } }));
  }
};

const handleUpdateServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; roleId?: string; name?: string; color?: string | null; permissions?: unknown }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to update roles', requestedServerId);
  if (!permissionContext) return;

  const roleId = typeof payload?.roleId === 'string' ? payload.roleId.trim() : '';
  const normalizedName = normalizeRoleName(payload?.name);
  const colorProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'color'));
  const normalizedColor = colorProvided ? normalizeRoleColor(payload?.color) : null;
  const permissionsProvided = Boolean(payload && Object.prototype.hasOwnProperty.call(payload, 'permissions'));
  const permissions = permissionsProvided ? normalizeRolePermissionsInput(payload?.permissions) : null;

  if (!roleId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role ID is required' } }));
    return;
  }
  if (!normalizedName) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role name is required' } }));
    return;
  }
  if (colorProvided && payload?.color != null && normalizedColor == null) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role color must be a hex value like #5865f2' } }));
    return;
  }

  try {
    const roleToUpdate = await getServerRoleById(permissionContext.serverId, roleId);
    if (!roleToUpdate) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role not found' } }));
      return;
    }
    if (!canManageRole(permissionContext.roles, roleToUpdate)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only update roles below your highest role' } }));
      return;
    }
    if (permissionsProvided && !canGrantPermissions(permissionContext.roles, permissions || [])) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only grant permissions you already have' } }));
      return;
    }

    const updatedRole = await updateServerRole({
      serverId: permissionContext.serverId,
      roleId,
      name: normalizedName,
      color: normalizedColor,
      ...(permissionsProvided ? { permissions } : {})
    });

    client.ws.send(JSON.stringify({
      type: 'server_role_updated',
      payload: { serverId: permissionContext.serverId, role: updatedRole }
    }));

    await broadcastServerRoles(permissionContext.serverId);
  } catch (error) {
    console.error('Failed to update server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to update server role' } }));
  }
};

const handleDeleteServerRole = async (
  client: ClientConnection,
  payload: { serverId?: string; roleId?: string }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to delete roles', requestedServerId);
  if (!permissionContext) return;

  const roleId = typeof payload?.roleId === 'string' ? payload.roleId.trim() : '';
  if (!roleId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role ID is required' } }));
    return;
  }

  try {
    const role = await getServerRoleById(permissionContext.serverId, roleId);
    if (!role) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role not found' } }));
      return;
    }
    if (!role.isDeletable || role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role cannot be deleted' } }));
      return;
    }
    if (!canManageRole(permissionContext.roles, role)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only delete roles below your highest role' } }));
      return;
    }

    await deleteServerRole(permissionContext.serverId, roleId);
    client.ws.send(JSON.stringify({
      type: 'server_role_deleted',
      payload: { serverId: permissionContext.serverId, roleId }
    }));
    await broadcastServerRoles(permissionContext.serverId);
  } catch (error) {
    console.error('Failed to delete server role:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to delete server role' } }));
  }
};

const handleReorderServerRoles = async (
  client: ClientConnection,
  payload: { serverId?: string; roles?: Array<{ id?: string; roleId?: string; position?: number }>; roleIds?: string[] }
) => {
  if (!client.userId) return;

  const requestedServerId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to reorder roles', requestedServerId);
  if (!permissionContext) return;

  const updates = Array.isArray(payload?.roles)
    ? payload.roles.map((entry) => ({
      roleId: typeof entry?.roleId === 'string' ? entry.roleId.trim() : typeof entry?.id === 'string' ? entry.id.trim() : '',
      position: Number(entry?.position)
    }))
    : Array.isArray(payload?.roleIds)
      ? payload.roleIds.map((roleId, index) => ({ roleId: typeof roleId === 'string' ? roleId.trim() : '', position: index + 1 }))
      : [];

  if (!updates.length) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Role reorder payload is required' } }));
    return;
  }

  try {
    const roles = await getServerRoles(permissionContext.serverId);
    const roleById = new Map(roles.map((role) => [role.id, role]));
    const seenRoleIds = new Set<string>();
    const actingHighestPosition = getHighestRolePosition(permissionContext.roles);
    const isAdminManager = rolesIncludeAdmin(permissionContext.roles);

    for (const update of updates) {
      const role = roleById.get(update.roleId);
      if (!role || seenRoleIds.has(update.roleId) || !Number.isInteger(update.position) || update.position < 1) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid role reorder payload' } }));
        return;
      }
      if (role.key === ADMIN_ROLE_KEY || role.key === ALL_USERS_ROLE_KEY) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Default roles cannot be manually reordered' } }));
        return;
      }
      if (!canManageRole(permissionContext.roles, role) || (!isAdminManager && update.position >= actingHighestPosition)) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only reorder roles below your highest role' } }));
        return;
      }
      seenRoleIds.add(update.roleId);
    }

    const updatedRoles = await reorderServerRoles(permissionContext.serverId, updates);
    client.ws.send(JSON.stringify({
      type: 'server_roles_reordered',
      payload: { serverId: permissionContext.serverId, roles: updatedRoles }
    }));
    await broadcastServerRoles(permissionContext.serverId);
  } catch (error) {
    console.error('Failed to reorder server roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to reorder server roles' } }));
  }
};

const handleAssignMemberRoles = async (
  client: ClientConnection,
  payload: { serverId?: string; userId?: string; roleIds?: string[] }
) => {
  if (!client.userId) return;

  const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
  const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
  const roleIds = Array.isArray(payload?.roleIds)
    ? payload.roleIds.filter((roleId): roleId is string => typeof roleId === 'string' && roleId.trim().length > 0)
    : [];

  if (!serverId || !userId) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Server ID and user ID are required' } }));
    return;
  }

  const permissionContext = await requireServerPermission(client, 'manage_roles', 'Insufficient permissions to assign member roles', serverId);
  if (!permissionContext) return;

  try {
    const targetUser = await getUserById(userId);
    if (!targetUser) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
      return;
    }

    const [targetRoles, availableRoles] = await Promise.all([
      getUserServerRoles(serverId, targetUser.id, targetUser.role),
      getServerRoles(serverId)
    ]);

    const requestedRoleIdSet = new Set(roleIds);
    const requestedServerRoles = availableRoles.filter((role) => requestedRoleIdSet.has(role.id));
    if (requestedServerRoles.length !== requestedRoleIdSet.size) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'One or more requested roles were not found' } }));
      return;
    }

    const targetHasAdminRole = targetRoles.some((role) => role.key === ADMIN_ROLE_KEY);
    const requestedHasAdminRole = requestedServerRoles.some((role) => role.key === ADMIN_ROLE_KEY);

    if (userId === client.userId && targetHasAdminRole && !requestedHasAdminRole) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You cannot remove your own admin role' } }));
      return;
    }

    if (userId === client.userId || !canManageMemberWithRoles(permissionContext.roles, targetRoles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only edit members below your highest role' } }));
      return;
    }

    if (!canGrantRoles(permissionContext.roles, requestedServerRoles)) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only assign roles below your highest role with permissions you already have' } }));
      return;
    }

    if (targetHasAdminRole && !requestedHasAdminRole) {
      const otherAdmins = await getUsers();
      let otherAdminExists = false;

      for (const user of otherAdmins) {
        if (user.id === targetUser.id) {
          continue;
        }

        if (await userHasServerRoleKey(serverId, user, [ADMIN_ROLE_KEY])) {
          otherAdminExists = true;
          break;
        }
      }

      if (!otherAdminExists) {
        client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Cannot remove the last admin role from the server' } }));
        return;
      }
    }

    await setUserServerRoles(serverId, userId, roleIds);
    const baseUser = await getUserById(userId);
    const hydratedUser = baseUser ? await hydrateUserWithServerRoles(serverId, baseUser) : null;
    if (!hydratedUser) {
      client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'User not found' } }));
      return;
    }

    await broadcastSerializedUserUpdate(hydratedUser);

    client.ws.send(JSON.stringify({
      type: 'member_roles_updated',
      payload: {
        serverId,
        user: hydratedUser,
        roleIds: hydratedUser.role_ids || []
      }
    }));
  } catch (error) {
    console.error('Failed to assign member roles:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to assign member roles' } }));
  }
};

const handleTestServerStorageS3 = async (
  client: ClientConnection,
  payload: {
    storage?: {
      enabled?: boolean;
      provider?: StorageSettingsProvider;
      providerUrl?: string;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKey?: string;
      secretKey?: string;
      prefix?: string;
      storageType?: 'data_dir' | 's3';
      s3?: {
        provider?: StorageSettingsProvider;
        providerUrl?: string;
        endpoint?: string;
        region?: string;
        bucket?: string;
        accessKey?: string;
        secretKey?: string;
        prefix?: string;
      };
    };
  }
) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_storage_settings', 'Insufficient permissions to test storage settings'))) {
    return;
  }

  const currentStorage = await getServerStorageSettings();
  const currentS3 = currentStorage?.s3 ?? null;
  const rawStorageInput = payload?.storage || {};
  const nestedS3Input = rawStorageInput?.s3;
  const storageInput: StorageSettingsInput = {
    enabled: typeof rawStorageInput?.enabled === 'boolean'
      ? rawStorageInput.enabled
      : rawStorageInput?.storageType === 's3',
    provider: rawStorageInput?.provider ?? nestedS3Input?.provider,
    providerUrl: rawStorageInput?.providerUrl ?? nestedS3Input?.providerUrl,
    endpoint: rawStorageInput?.endpoint ?? nestedS3Input?.endpoint,
    region: rawStorageInput?.region ?? nestedS3Input?.region,
    bucket: rawStorageInput?.bucket ?? nestedS3Input?.bucket,
    accessKey: rawStorageInput?.accessKey ?? nestedS3Input?.accessKey,
    secretKey: rawStorageInput?.secretKey ?? nestedS3Input?.secretKey,
    prefix: rawStorageInput?.prefix ?? nestedS3Input?.prefix
  };

  try {
    const mergedS3Config = buildMergedS3ConfigFromInput(currentS3, storageInput);

    const validation = await validateS3Configuration(mergedS3Config);
    client.ws.send(JSON.stringify({
      type: 'server_storage_test_result',
      payload: validation.ok
        ? { ok: true, message: 'S3 connection test succeeded.' }
        : { ok: false, message: validation.message }
    }));
  } catch (error) {
    client.ws.send(JSON.stringify({
      type: 'server_storage_test_result',
      payload: {
        ok: false,
        message: error instanceof Error ? error.message : 'Invalid S3 configuration'
      }
    }));
  }
};

const handleGetServerStorageSettings = async (client: ClientConnection) => {
  if (!client.userId) return;

  if (!(await requireServerPermission(client, 'manage_storage_settings', 'Insufficient permissions to read storage settings'))) {
    return;
  }

  try {
    const settings = await getServerStorageSettings();
    client.ws.send(JSON.stringify({
      type: 'server_storage_settings',
      payload: buildAdminStorageSettingsPayload(settings)
    }));
  } catch (error) {
    console.error('Failed to read storage settings:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read storage settings' } }));
  }
};

const handleGetServer = async (client: ClientConnection) => {
  if (!client.userId) return;

  try {
    const server = await getServer();
    client.ws.send(JSON.stringify({
      type: 'server_state',
      payload: { server }
    }));
  } catch (error) {
    console.error('Failed to read server state:', error);
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Failed to read server state' } }));
  }
};

const handleVoiceStateUpdate = async (client: ClientConnection, payload: { channel_id: string, isMuted: boolean, isDeafened: boolean, request_id?: string }) => {
  if (!client.userId) return;
  const channel_id = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channel_id) return;
  const { isMuted, isDeafened } = payload;

  const room = rooms.get(channel_id);
  if (!room) return;

  const peer = room.peers.get(client.userId);
  if (!peer) return;
  if (!isRoomPeerOwned(room, client, peer)) {
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify({
        type: 'error',
        payload: {
          message: room.type === 'drive'
            ? 'Join the drive channel before media signaling'
            : 'Join the voice channel before media signaling',
          request_id: payload?.request_id ?? null
        }
      }));
    }
    return;
  }

  peer.isMuted = isMuted;
  peer.isDeafened = isDeafened;

  for (const producer of peer.producers.values()) {
    const producerSource = (producer.appData as { source?: unknown } | undefined)?.source;
    const source: MediaSource = normalizeMediaSource(producerSource, producer.kind);

    // Mute/deafen state must only gate microphone producers.
    // Pausing screen/camera producers causes remote video frame freeze/black screen.
    if (source !== 'mic') {
      continue;
    }

    if (isMuted || isDeafened) {
      if (typeof producer.pause !== 'function') continue;
      await producer.pause();
    } else {
      if (typeof producer.resume !== 'function') continue;
      await producer.resume();
    }
    if (!isRoomPeerOwned(room, client, peer)) return;
  }

  // Broadcast to all authenticated users
  connectionManager.broadcastToAuthenticated({
    type: 'voice_state_updated',
    payload: {
      channel_id,
      user_id: client.userId,
      isMuted,
      isDeafened
    }
  });
};

const handleCreateServer = async (client: ClientConnection, payload: { name: string }) => {
  if (!client.userId) return;
  const { name } = payload;
  
  const server = await createServer(name);
  
  // Create default category and channel
  const category = await createCategory('Text Channels', 0);
  const channel = await createChannel(category.id, 'general', 'text', 0);
  
  // Update server's welcomeChannelId
  await updateServerSettings(server.id, server.title || server.name, null, channel.id);
  
  const updatedServer = await getServer();
  
  client.ws.send(JSON.stringify({
    type: 'SERVER_CREATED',
    payload: { server: updatedServer }
  }));
};

const handleUpdateServerSettingsUppercase = async (client: ClientConnection, payload: { serverId: string, title: string, rulesChannelId: string | null, welcomeChannelId: string | null }) => {
  await handleUpdateServerSettings(client, payload);
};

const handleJoinServer = async (client: ClientConnection, payload: { serverId: string }) => {
  if (!client.userId) return;
  const { serverId } = payload;
  
  const server = await getServer();
  if (!server || server.id !== serverId) return;
  
  const user = await getUserById(client.userId);
  if (!user) return;

  const activeBan = await getMatchingActiveBan({
    targetUserId: user.id,
    targetPublicKey: user.public_key,
    targetIp: normalizeIp(client.ipAddress)
  });

  if (activeBan) {
    client.ws.send(JSON.stringify({
      type: 'error',
      payload: { message: activeBan.reason || 'You are banned from this server.' }
    }));
    return;
  }
  
  if (server.welcomeChannelId) {
    const welcomeContent = `Just joined the server!`;
    const message = await createMessage(server.welcomeChannelId, user.id, welcomeContent);
    const messageWithUser = await withMessageEmbeds({ ...message, user });
    
    connectionManager.broadcastToAuthenticated({
      type: 'NEW_MESSAGE',
      payload: { message: messageWithUser }
    });
  }
  
  client.ws.send(JSON.stringify({
    type: 'SERVER_JOINED',
    payload: { serverId }
  }));
};

const parseDeleteMode = (input: unknown): MessageDeleteMode => {
  if (typeof input !== 'string') return 'none';
  const normalized = input.trim().toLowerCase();
  if (normalized === 'all') return 'all';
  if (normalized === 'hours' || normalized === 'hour' || normalized === 'last_hour' || normalized === 'lasthour' || normalized === '1h') {
    return 'hours';
  }
  return 'none';
};

const extractDeleteOptions = (payload: {
  deleteMode?: unknown;
  delete_mode?: unknown;
  deleteHours?: unknown;
  delete_hours?: unknown;
  deleteLastHour?: unknown;
  lastHour?: unknown;
}) => {
  const rawDeleteMode = payload?.deleteMode ?? payload?.delete_mode;
  const inferredHoursMode = payload?.deleteLastHour === true || payload?.lastHour === true;
  const deleteMode = inferredHoursMode ? 'hours' : parseDeleteMode(rawDeleteMode);

  const rawDeleteHours = payload?.deleteHours ?? payload?.delete_hours;
  const parsedHours =
    typeof rawDeleteHours === 'number'
      ? rawDeleteHours
      : typeof rawDeleteHours === 'string'
        ? Number(rawDeleteHours)
        : undefined;

  const deleteHours =
    deleteMode === 'hours'
      ? Math.max(1, Math.floor(Number.isFinite(parsedHours as number) ? (parsedHours as number) : 1))
      : undefined;

  return { deleteMode, deleteHours } as const;
};

const normalizeIp = (value?: string): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  return trimmed;
};

const isProtectedSystemOrRssBotUser = (user: { role?: string | null; public_key?: string | null; username?: string | null }): boolean => {
  const role = (user.role || '').trim().toLowerCase();
  const publicKey = (user.public_key || '').trim();
  const username = (user.username || '').trim();

  if (role === 'system') return true;
  if (publicKey === '__system__' || publicKey === '__rss_bot__') return true;
  return role === 'bot' && username === 'RSS Bot';
};

const removeUserFromDriveChannels = async (userId: string) => {
  for (const connection of connectionManager.getClients()) {
    if (connection.userId === userId) {
      for (const channel_id of driveParticipants.channelsFor(connection)) await handleLeaveVoiceChannel(connection, { channel_id });
    }
  }
};

const handleKickMember = async (
  client: ClientConnection,
  payload: {
    targetUserId: string;
    reason?: string;
    deleteMode?: MessageDeleteMode;
    delete_mode?: MessageDeleteMode;
    deleteHours?: number;
    delete_hours?: number;
    deleteLastHour?: boolean;
    lastHour?: boolean;
  }
) => {
  if (!client.userId) return;
  const moderationContext = await requireServerPermission(client, 'moderate_members', 'Insufficient permissions');
  if (!moderationContext) {
    return;
  }
  const moderator = moderationContext.user;

  const targetUserId = payload?.targetUserId;
  if (!targetUserId || targetUserId === moderator.id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid target user' } }));
    return;
  }

  const targetUser = await getUserById(targetUserId);
  if (!targetUser) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Target user not found' } }));
    return;
  }

  if (isProtectedSystemOrRssBotUser(targetUser)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'System and RSS bot users cannot be kicked' } }));
    return;
  }

  const targetRoles = await getUserServerRoles(moderationContext.serverId, targetUser.id, targetUser.role);
  if (getHighestRolePosition(targetRoles) >= getHighestRolePosition(moderationContext.roles)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only moderate members below your highest role' } }));
    return;
  }

  const { deleteMode, deleteHours } = extractDeleteOptions(payload || {});
  const reason = (payload?.reason || '').trim() || 'You were kicked from this server.';
  const targetIp = normalizeIp(connectionManager.getUserIp(targetUser.id) || targetUser.last_ip || undefined);

  if (deleteMode !== 'none') {
    await deleteMessagesByUser(targetUser.id, deleteMode, deleteHours);
  }

  const isOnlineNow = connectionManager.isUserOnline(targetUser.id);
  await createModerationAction({
    targetUserId: targetUser.id,
    moderatorUserId: moderator.id,
    actionType: 'kick',
    reason,
    deleteMode,
    deleteHours,
    targetIp,
    enforced: isOnlineNow
  });

  connectionManager.broadcastToAuthenticated({
    type: 'member_removed',
    payload: {
      actionType: 'kick',
      userId: targetUser.id,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      targetIp
    }
  });

  await revokeInbox(targetUser.id);
  if (isOnlineNow) {
    connectionManager.sendToUser(targetUser.id, {
      type: 'moderation_action_enforced',
      payload: {
        actionType: 'kick',
        reason,
        deleteMode,
        deleteHours: deleteHours || null,
        blacklistIdentity: false,
        blacklistIp: false,
        targetIp
      }
    });
    connectionManager.closeUserConnections(targetUser.id);
    await removeUserFromDriveChannels(targetUser.id);
  }

  client.ws.send(JSON.stringify({
    type: 'moderation_action_applied',
    payload: {
      actionType: 'kick',
      targetUserId: targetUser.id,
      enforcedImmediately: isOnlineNow,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      targetIp
    }
  }));
};

const handleBanMember = async (
  client: ClientConnection,
  payload: {
    targetUserId: string;
    reason?: string;
    deleteMode?: MessageDeleteMode;
    delete_mode?: MessageDeleteMode;
    deleteHours?: number;
    delete_hours?: number;
    deleteLastHour?: boolean;
    lastHour?: boolean;
    blacklistIdentity?: boolean;
    blacklistIp?: boolean;
  }
) => {
  if (!client.userId) return;
  const moderationContext = await requireServerPermission(client, 'moderate_members', 'Insufficient permissions');
  if (!moderationContext) {
    return;
  }
  const moderator = moderationContext.user;

  const targetUserId = payload?.targetUserId;
  if (!targetUserId || targetUserId === moderator.id) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid target user' } }));
    return;
  }

  const targetUser = await getUserById(targetUserId);
  if (!targetUser) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Target user not found' } }));
    return;
  }

  if (isProtectedSystemOrRssBotUser(targetUser)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'System and RSS bot users cannot be banned' } }));
    return;
  }

  const targetRoles = await getUserServerRoles(moderationContext.serverId, targetUser.id, targetUser.role);
  if (getHighestRolePosition(targetRoles) >= getHighestRolePosition(moderationContext.roles)) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'You can only moderate members below your highest role' } }));
    return;
  }

  const { deleteMode, deleteHours } = extractDeleteOptions(payload || {});
  const reason = (payload?.reason || '').trim() || 'You were banned from this server.';
  const blacklistIdentity = payload?.blacklistIdentity !== false;
  const blacklistIp = payload?.blacklistIp === true;
  const targetIp = normalizeIp(connectionManager.getUserIp(targetUser.id) || targetUser.last_ip || undefined);

  if (!blacklistIdentity && !blacklistIp) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'At least one blacklist dimension is required' } }));
    return;
  }

  if (blacklistIp && !targetIp) {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Cannot apply IP blacklist without a known target IP' } }));
    return;
  }

  if (deleteMode !== 'none') {
    await deleteMessagesByUser(targetUser.id, deleteMode, deleteHours);
  }

  await createBanRule({
    targetUserId: targetUser.id,
    targetPublicKey: targetUser.public_key,
    targetIp,
    blacklistIdentity,
    blacklistIp,
    reason,
    moderatorUserId: moderator.id
  });

  const isOnlineNow = connectionManager.isUserOnline(targetUser.id);
  await createModerationAction({
    targetUserId: targetUser.id,
    moderatorUserId: moderator.id,
    actionType: 'ban',
    reason,
    deleteMode,
    deleteHours,
    blacklistIdentity,
    blacklistIp,
    targetIp,
    enforced: isOnlineNow
  });

  connectionManager.broadcastToAuthenticated({
    type: 'member_removed',
    payload: {
      actionType: 'ban',
      userId: targetUser.id,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      blacklistIdentity,
      blacklistIp,
      targetIp
    }
  });

  await revokeInbox(targetUser.id);
  if (isOnlineNow) {
    connectionManager.sendToUser(targetUser.id, {
      type: 'moderation_action_enforced',
      payload: {
        actionType: 'ban',
        reason,
        deleteMode,
        deleteHours: deleteHours || null,
        blacklistIdentity,
        blacklistIp,
        targetIp
      }
    });
    connectionManager.closeUserConnections(targetUser.id);
    await removeUserFromDriveChannels(targetUser.id);
  }

  client.ws.send(JSON.stringify({
    type: 'moderation_action_applied',
    payload: {
      actionType: 'ban',
      targetUserId: targetUser.id,
      enforcedImmediately: isOnlineNow,
      reason,
      deleteMode,
      deleteHours: deleteHours || null,
      blacklistIdentity,
      blacklistIp,
      targetIp
    }
  }));
};

