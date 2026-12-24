import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../../db';
import { getServer } from '../../models';
import {
  buildS3StorageKey,
  deleteFileFromS3,
  listS3KeysByPrefix,
  type S3StorageConfig,
  uploadFileToS3
} from '../../storage/s3Storage';
import { getPersistedS3Config, getStorageRuntimeConfig } from './storageConfig';

const MAX_SERVER_ICON_SIZE_BYTES = 2 * 1024 * 1024;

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

export const normalizePersistedServerIconPath = (serverId: string, iconPath: string | null | undefined): string | null => {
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

export const cleanupServerIconReference = async (serverId: string, iconPath: string | null | undefined) => {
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

export const cleanupStaleS3ServerIcons = async (input: {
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

export const storeServerIcon = async (serverId: string, iconDataUrl: string): Promise<string> => {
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

export const migrateServerIconToS3IfNeeded = async (input: {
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
