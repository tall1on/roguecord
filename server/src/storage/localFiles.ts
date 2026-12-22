import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../db';

const filesRootDir = path.resolve(dataDir, 'files');

const getSafeChannelFilesDir = (channelId: string) => {
  const safeChannelId = (channelId || '').replace(/[^a-zA-Z0-9-]/g, '');
  const dir = path.resolve(filesRootDir, safeChannelId);
  if (!dir.startsWith(filesRootDir)) {
    throw new Error('Unsafe channel path');
  }
  return dir;
};

export const ensureChannelFilesDir = (channelId: string) => {
  const dir = getSafeChannelFilesDir(channelId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export const resolveSafeStoredFilePath = (channelId: string, storageName: string) => {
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
