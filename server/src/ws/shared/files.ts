import fs from 'node:fs';
import path from 'node:path';
import { createMessageAttachment, getMessageAttachments } from '../../models';
import { signFilePath } from '../../storage/fileSignature';
import { resolveSafeStoredFilePath } from '../../storage/localFiles';
import { createPresignedReadUrlForS3, deleteFileFromS3, type S3StorageConfig } from '../../storage/s3Storage';
import { StorageBusyError, withStorageWrite } from '../../storage/storageGate';
import { MAX_UPLOAD_FILE_SIZE_BYTES } from '../../uploads';
import { ClientConnection } from '../connectionManager';
import { getPersistedS3Config } from './storageConfig';

export const MAX_FOLDER_FILE_SIZE_BYTES = MAX_UPLOAD_FILE_SIZE_BYTES;

export const BLOCKED_FOLDER_UPLOAD_EXTENSIONS = new Set([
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

export const sanitizeFileName = (name: string) => {
  const base = path.basename(name || '').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim();
  return base || 'file';
};

export const getNormalizedFileExtension = (name: string) => {
  const extension = path.extname(name || '');
  return extension.replace('.', '').trim().toLowerCase();
};

const buildStoredFileUrl = (storageProvider: 'data_dir' | 's3', channelId: string, storageName: string, storageKey: string | null) => {
  if (storageProvider === 's3' && storageKey) {
    return null;
  }
  return signFilePath(`/files/${encodeURIComponent(channelId)}/${encodeURIComponent(storageName)}`);
};

export const buildAttachmentReadUrl = async (input: {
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

export const enrichMessageAttachmentsForClient = async <T extends { id: string; channel_id: string }>(messages: T[]) => {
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

export const deleteStoredMessageAttachment = async (channelId: string, attachment: {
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

/** For records that are already gone: a file that cannot be removed must not stop the rest. */
export const deleteStoredFiles = async (files: Array<Parameters<typeof deleteStoredMessageAttachment>[1] & { channel_id: string }>) => {
  for (const file of files) {
    try {
      await deleteStoredMessageAttachment(file.channel_id, file);
    } catch (error) {
      console.warn('Failed to remove a stored file:', { channelId: file.channel_id, storageName: file.storage_name, error });
    }
  }
};

/** Runs a handler that stores files, or tells the client to retry while storage is being moved. */
export const storeFile = async (client: ClientConnection, handler: () => Promise<void>) => {
  try {
    await withStorageWrite(handler);
  } catch (error) {
    if (!(error instanceof StorageBusyError)) throw error;
    client.ws.send(JSON.stringify({ type: 'error', payload: { message: error.message } }));
  }
};

export const createMessageAttachmentRecord = async (input: {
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
