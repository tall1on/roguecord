import crypto from 'node:crypto';
import fs from 'node:fs';
import type { EventImage, ServerEvent } from '../../models';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from '../../storage/localFiles';
import { buildS3StorageKey, uploadFileToS3 } from '../../storage/s3Storage';
import { buildAttachmentReadUrl, deleteStoredFiles } from './files';
import { getPersistedS3Config, getStorageRuntimeConfig } from './storageConfig';

/** Where the pictures of events are stored, next to the files of the channels. */
export const EVENT_IMAGE_FOLDER = 'event-images';
export const MAX_EVENT_IMAGE_BYTES = 2 * 1024 * 1024;
export const NO_EVENT_IMAGE: EventImage = { image_storage_provider: null, image_storage_key: null, image_storage_name: null, image_mime_type: null };

type ParsedImage = { buffer: Buffer; mimeType: string; extension: string };

const TYPES: { mimeType: string; extension: string; start: string }[] = [
  { mimeType: 'image/png', extension: 'png', start: '89504e470d0a1a0a' },
  { mimeType: 'image/jpeg', extension: 'jpg', start: 'ffd8ff' },
  { mimeType: 'image/gif', extension: 'gif', start: '474946383' }
];

/** Reads a picture that was sent as a data URL, or returns what is wrong with it. */
export const parseEventImage = (value: unknown): ParsedImage | string => {
  if (typeof value !== 'string') return 'Invalid picture';
  if (value.length > MAX_EVENT_IMAGE_BYTES * 1.4) return 'The picture can have up to 2 MB';
  const data = /^data:image\/(?:png|jpeg|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1];
  const buffer = Buffer.from(data ?? '', 'base64');
  const type = TYPES.find(({ start }) => buffer.subarray(0, 8).toString('hex').startsWith(start));
  if (!type) return 'The picture has to be a PNG, JPEG or GIF';
  return buffer.length > MAX_EVENT_IMAGE_BYTES ? 'The picture can have up to 2 MB' : { buffer, mimeType: type.mimeType, extension: type.extension };
};

export const storeEventImage = async ({ buffer, mimeType, extension }: ParsedImage): Promise<EventImage> => {
  const name = `${crypto.randomUUID()}.${extension}`;
  const { storageType, s3Config } = await getStorageRuntimeConfig();
  const image = { image_storage_name: name, image_mime_type: mimeType };
  if (storageType === 's3' && s3Config) {
    const key = buildS3StorageKey(s3Config.prefix, EVENT_IMAGE_FOLDER, name);
    await uploadFileToS3({ config: s3Config, key, buffer, mimeType });
    return { ...image, image_storage_provider: 's3', image_storage_key: key };
  }
  ensureChannelFilesDir(EVENT_IMAGE_FOLDER);
  await fs.promises.writeFile(resolveSafeStoredFilePath(EVENT_IMAGE_FOLDER, name), buffer);
  return { ...image, image_storage_provider: 'data_dir', image_storage_key: null };
};

export const getEventImageUrl = async (event: Pick<ServerEvent, keyof EventImage>): Promise<string | null> =>
  event.image_storage_provider && event.image_storage_name ? buildAttachmentReadUrl({
    storageProvider: event.image_storage_provider, channelId: EVENT_IMAGE_FOLDER, storageName: event.image_storage_name, storageKey: event.image_storage_key,
    originalName: event.image_storage_name, mimeType: event.image_mime_type, persistedS3Config: await getPersistedS3Config()
  }) : null;

export const deleteEventImage = async ({ image_storage_provider, image_storage_key, image_storage_name }: EventImage): Promise<void> => {
  if (!image_storage_provider || !image_storage_name) return;
  await deleteStoredFiles([{
    channel_id: EVENT_IMAGE_FOLDER, storage_provider: image_storage_provider, storage_key: image_storage_key, storage_name: image_storage_name
  }]);
};
