import type { HandlerMap } from '../registry';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createFolderChannelFile,
  deleteFolderChannelFileById,
  getChannelById,
  getFolderChannelFileById,
  getFolderChannelFiles,
  getUserById
} from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { buildS3StorageKey, deleteFileFromS3, downloadFileFromS3, uploadFileToS3 } from '../../storage/s3Storage';
import type { ClientConnection } from '../connectionManager';
import { broadcastToChannel, requireChannelPermission } from '../shared/channelAccess';
import {
  BLOCKED_FOLDER_UPLOAD_EXTENSIONS,
  getNormalizedFileExtension,
  MAX_FOLDER_FILE_SIZE_BYTES,
  sanitizeFileName,
  storeFile
} from '../shared/files';
import { getPersistedS3Config, getStorageRuntimeConfig } from '../shared/storageConfig';

const handleFolderListFiles = async (client: ClientConnection, payload: { channel_id?: string }) => {
  if (!client.userId) return;
  const channelId = typeof payload?.channel_id === 'string' ? payload.channel_id : '';
  if (!channelId) return;

  const channel = await getChannelById(channelId);
  if (!channel || channel.type !== 'folder') {
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: 'Folder channel not found' } }));
    return;
  }

  if (!(await requireChannelPermission(client, channelId, 'view_channel', '', 'Folder channel not found'))) return;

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

  if (!(await requireChannelPermission(client, channelId, 'manage_folder_files', 'Insufficient permissions to upload files', 'Folder channel not found'))) return;
  const user = await getUserById(client.userId);
  if (!user) return;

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

    await broadcastToChannel(channelId, {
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

  if (!(await requireChannelPermission(client, channelId, 'view_channel', '', 'Folder channel not found'))) return;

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

  if (!(await requireChannelPermission(client, channelId, 'manage_folder_files', 'Insufficient permissions to delete files', 'Folder channel not found'))) return;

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

  await broadcastToChannel(channelId, {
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

/** Message types this module answers. */
export const folderHandlers: HandlerMap = {
  folder_list_files: handleFolderListFiles,
  folder_upload_file: (client, payload) => storeFile(client, () => handleFolderUploadFile(client, payload)),
  folder_download_file: handleFolderDownloadFile,
  folder_delete_file: handleFolderDeleteFile
};
