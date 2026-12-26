import fs from 'node:fs';
import {
  getAllFolderChannelFiles,
  getAllMessageAttachments,
  getExpressions,
  updateExpressionStorage,
  getEvents,
  setEventImageStorage,
  updateFolderChannelFileStorage,
  updateMessageAttachmentStorage
} from '../models';
import { EXPRESSION_FOLDER } from './expressionFiles';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from './localFiles';
import {
  buildS3StorageKey,
  deleteFileFromS3,
  downloadFileFromS3ForMigration,
  isMissingS3ObjectError,
  uploadFileToS3,
  type S3StorageConfig
} from './s3Storage';

export type StorageMigrationTarget = 'data_dir' | 's3';

export type StorageMigrationProgressState = {
  total: number;
  done: number;
  startedAt: string;
};

type StoredRecord = {
  kind: 'folder_file' | 'message_attachment' | 'expression' | 'event_image';
  id: string;
  channelId: string;
  storageName: string;
  mimeType: string | null;
  storageProvider: StorageMigrationTarget;
  storageKey: string | null;
  migratedToS3At: string | null;
};

/** A record as it was before the move, with the copy that was made for it (if any). */
type MovedRecord = { record: StoredRecord; localCopy?: string; s3Copy?: string };

type StorageMigrationInput = {
  target: StorageMigrationTarget;
  sourceS3Config: S3StorageConfig | null;
  targetS3Config: S3StorageConfig | null;
  onProgress: (progress: StorageMigrationProgressState) => Promise<void>;
};

const isSameS3Config = (left: S3StorageConfig, right: S3StorageConfig) => (
  left.provider === right.provider
  && (left.providerUrl || '') === (right.providerUrl || '')
  && left.endpoint === right.endpoint
  && left.region === right.region
  && left.bucket === right.bucket
  && left.accessKey === right.accessKey
  && left.secretKey === right.secretKey
  && (left.prefix || '') === (right.prefix || '')
);

const listStoredRecords = async (): Promise<StoredRecord[]> => {
  const folderFiles = await getAllFolderChannelFiles();
  const attachments = await getAllMessageAttachments();
  const expressions = (await getExpressions()).map((file) => ({ ...file, channel_id: EXPRESSION_FOLDER }));
  const eventImages: StoredRecord[] = (await getEvents()).flatMap((event) => event.image_storage_provider && event.image_storage_name ? [{
    kind: 'event_image', id: event.id, channelId: 'event-images', storageName: event.image_storage_name, mimeType: event.image_mime_type,
    storageProvider: event.image_storage_provider, storageKey: event.image_storage_key, migratedToS3At: null
  }] : []);
  const files: StoredRecord[] = [
    ...folderFiles.map((file) => ({ file, kind: 'folder_file' as const, migratedToS3At: file.migrated_to_s3_at || null })),
    ...attachments.map((file) => ({ file, kind: 'message_attachment' as const, migratedToS3At: null })),
    ...expressions.map((file) => ({ file, kind: 'expression' as const, migratedToS3At: null }))
  ].map(({ file, kind, migratedToS3At }) => ({
    kind,
    id: file.id,
    channelId: file.channel_id,
    storageName: file.storage_name,
    mimeType: file.mime_type || null,
    storageProvider: file.storage_provider,
    storageKey: file.storage_key,
    migratedToS3At
  }));
  return [...files, ...eventImages];
};

const updateStoredRecord = async (record: StoredRecord) => {
  const { storageProvider, storageKey, migratedToS3At } = record;
  if (record.kind === 'folder_file') {
    await updateFolderChannelFileStorage({ fileId: record.id, storageProvider, storageKey, migratedToS3At });
  } else if (record.kind === 'expression') {
    await updateExpressionStorage(record.id, storageProvider, storageKey);
  } else if (record.kind === 'event_image') {
    await setEventImageStorage(record.id, storageProvider, storageKey);
  } else {
    await updateMessageAttachmentStorage({ attachmentId: record.id, storageProvider, storageKey });
  }
};

const readLocal = (record: StoredRecord): Buffer | null => {
  const file = resolveSafeStoredFilePath(record.channelId, record.storageName);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
};

const readS3 = async (record: StoredRecord, config: S3StorageConfig | null): Promise<Buffer | null> => {
  if (!record.storageKey) return null;
  if (!config) throw new Error(`Missing source S3 configuration for ${record.kind} ${record.id}`);
  try {
    return (await downloadFileFromS3ForMigration({ config, key: record.storageKey })).buffer;
  } catch (error) {
    if (isMissingS3ObjectError(error)) return null;
    throw error;
  }
};

const moveRecord = async (record: StoredRecord, input: StorageMigrationInput, moved: MovedRecord[]) => {
  const { target, sourceS3Config, targetS3Config } = input;
  const onS3 = record.storageProvider === 's3' && Boolean(record.storageKey);
  let buffer: Buffer | null;
  if (target === 'data_dir') {
    if (record.storageProvider === 'data_dir') return;
    buffer = await readS3(record, sourceS3Config);
  } else if (!onS3) {
    buffer = readLocal(record);
  } else if (!sourceS3Config) {
    // Left by a move to S3 that was cut off by a restart: the original is still on disk.
    buffer = readLocal(record) ?? await readS3(record, targetS3Config);
  } else {
    if (isSameS3Config(sourceS3Config, targetS3Config!)) return;
    buffer = await readS3(record, sourceS3Config);
  }

  const migratedToS3At = record.kind === 'folder_file' && target === 's3' ? new Date().toISOString() : null;
  let storageKey: string | null = null;
  // Noted before anything is written, so a failure half-way through a file is undone as well.
  const entry: MovedRecord = { record };
  moved.push(entry);

  if (!buffer) {
    console.warn('[STORAGE MIGRATION] Source file is missing; only updating its record', {
      kind: record.kind, id: record.id, key: record.storageKey, target
    });
  } else if (target === 's3') {
    storageKey = buildS3StorageKey(targetS3Config!.prefix, record.channelId, record.storageName);
    // Between two S3 configurations the target may be the very same object, so it is never removed.
    if (!onS3) entry.s3Copy = storageKey;
    await uploadFileToS3({ config: targetS3Config!, key: storageKey, buffer, mimeType: record.mimeType });
  } else {
    ensureChannelFilesDir(record.channelId);
    entry.localCopy = resolveSafeStoredFilePath(record.channelId, record.storageName);
    fs.writeFileSync(entry.localCopy, buffer);
  }
  await updateStoredRecord({ ...record, storageProvider: target, storageKey, migratedToS3At });
};

const attempt = async (action: string, record: StoredRecord, run: () => Promise<void>) => {
  try {
    await run();
  } catch (error) {
    console.error(`[STORAGE MIGRATION] ${action} failed`, { kind: record.kind, id: record.id, error });
  }
};

const removeLocal = async (file: string) => fs.rmSync(file, { force: true });

/** Points every record back to its original, which is still in place, and drops the new copies. */
const undo = async (moved: MovedRecord[], targetS3Config: S3StorageConfig | null) => {
  for (const { record, localCopy, s3Copy } of moved.reverse()) {
    await attempt('Restoring a file record', record, async () => {
      await updateStoredRecord(record);
      if (localCopy) await removeLocal(localCopy);
      if (s3Copy) await deleteFileFromS3({ config: targetS3Config!, key: s3Copy });
    });
  }
};

/**
 * Copies every stored file to the target storage. Originals are removed only after all files were
 * copied, and only the ones that were copied, so a failed or interrupted move never loses a file.
 * Run it inside withStorageMove so that no file is added meanwhile.
 */
export const runStorageMigration = async (input: StorageMigrationInput): Promise<StorageMigrationProgressState> => {
  if (input.target === 's3' && !input.targetS3Config) {
    throw new Error('Missing target S3 configuration for storage migration');
  }
  const records = await listStoredRecords();
  const progress = { total: records.length, done: 0, startedAt: new Date().toISOString() };
  const moved: MovedRecord[] = [];
  await input.onProgress(progress);

  try {
    for (const record of records) {
      await moveRecord(record, input, moved);
      progress.done += 1;
      await input.onProgress(progress);
    }
  } catch (error) {
    await undo(moved, input.targetS3Config);
    throw error;
  }

  for (const { record, localCopy, s3Copy } of moved) {
    await attempt('Removing a moved original', record, async () => {
      if (s3Copy) await removeLocal(resolveSafeStoredFilePath(record.channelId, record.storageName));
      if (localCopy) await deleteFileFromS3({ config: input.sourceS3Config!, key: record.storageKey! });
    });
  }
  return progress;
};
