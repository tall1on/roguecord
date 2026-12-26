import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createMessageAttachment, type MessageAttachment } from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { buildS3StorageKey, uploadFileToS3 } from '../../storage/s3Storage';
import { BLOCKED_FOLDER_UPLOAD_EXTENSIONS, getNormalizedFileExtension } from './files';
import { getStorageRuntimeConfig } from './storageConfig';

export const isBlockedFileName = (name: string): boolean => BLOCKED_FOLDER_UPLOAD_EXTENSIONS.has(getNormalizedFileExtension(name));

/** Stores a file that arrived with a message. Call it inside `withStorageWrite`, before the message is published. */
export async function storeMessageFile(
  message: { id: string; channel_id: string }, { originalName, mimeType, data }: { originalName: string; mimeType: string | null; data: Buffer }
): Promise<MessageAttachment> {
  const storageName = `${crypto.randomUUID()}${path.extname(originalName).slice(0, 20)}`;
  const { storageType, s3Config } = await getStorageRuntimeConfig();
  const storageKey = storageType === 's3' && s3Config ? buildS3StorageKey(s3Config.prefix, message.channel_id, storageName) : null;
  if (storageKey) {
    await uploadFileToS3({ config: s3Config!, key: storageKey, buffer: data, mimeType });
  } else {
    ensureChannelFilesDir(message.channel_id);
    await fs.promises.writeFile(resolveSafeStoredFilePath(message.channel_id, storageName), data);
  }
  return createMessageAttachment({
    messageId: message.id, originalName, storageName, storageProvider: storageKey ? 's3' : 'data_dir', storageKey, mimeType, sizeBytes: data.length
  });
}
