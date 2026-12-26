import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EXPRESSION_MIME_TYPES } from '../expressions/media';
import { getExpressionByFile } from '../models';
import { deleteStoredFiles } from '../ws/shared/files';
import { getPersistedS3Config, getStorageRuntimeConfig } from '../ws/shared/storageConfig';
import { ensureChannelFilesDir, resolveSafeStoredFilePath } from './localFiles';
import { buildS3StorageKey, getFileStreamFromS3, isMissingS3ObjectError, uploadFileToS3 } from './s3Storage';

/** They are stored next to the files of channels, as if this was a channel. */
export const EXPRESSION_FOLDER = 'expressions';
const ADDRESS = /^\/expressions\/([\w-]{1,80}\.(png|jpg|gif|webp|wav))$/;

export type StoredExpressionFile = { storage_provider: 'data_dir' | 's3'; storage_key: string | null; storage_name: string };

/** Call it inside of `storeFile`. */
export async function saveExpressionFile(storageName: string, data: Buffer, mimeType: string): Promise<StoredExpressionFile> {
  const { storageType, s3Config } = await getStorageRuntimeConfig();
  if (storageType === 's3' && s3Config) {
    const key = buildS3StorageKey(s3Config.prefix, EXPRESSION_FOLDER, storageName);
    await uploadFileToS3({ config: s3Config, key, buffer: data, mimeType });
    return { storage_provider: 's3', storage_key: key, storage_name: storageName };
  }
  ensureChannelFilesDir(EXPRESSION_FOLDER);
  await fs.promises.writeFile(resolveSafeStoredFilePath(EXPRESSION_FOLDER, storageName), data);
  return { storage_provider: 'data_dir', storage_key: null, storage_name: storageName };
}

export const removeExpressionFile = (file: StoredExpressionFile): Promise<void> => deleteStoredFiles([{ ...file, channel_id: EXPRESSION_FOLDER }]);

export const expressionUrl = (storageName: string): string => `/expressions/${storageName}`;

async function readFile(name: string): Promise<Buffer | null> {
  const file = await getExpressionByFile(name);
  if (!file) return null;
  try {
    if (file.storage_provider !== 's3') return await fs.promises.readFile(resolveSafeStoredFilePath(EXPRESSION_FOLDER, name));
    const config = await getPersistedS3Config();
    if (!config || !file.storage_key) return null;
    const { body } = await getFileStreamFromS3({ config, key: file.storage_key });
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    return Buffer.concat(chunks);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || isMissingS3ObjectError(error)) return null;
    throw error;
  }
}

/** Answers requests for pictures and sounds. Returns false if the address belongs to something else. */
export async function serveExpression(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!path.startsWith('/expressions/')) return false;
  const address = ADDRESS.exec(path);
  const headers = { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
  const refuse = (status: number) => res.writeHead(status, { ...headers, 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') refuse(405);
  else {
    try {
      const data = address && await readFile(address[1]!);
      if (!data) refuse(404);
      else {
        res.writeHead(200, {
          ...headers,
          'Content-Type': EXPRESSION_MIME_TYPES[address[2] as keyof typeof EXPRESSION_MIME_TYPES],
          'Content-Length': data.length,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          // The address has a part of the hash of the file, and the file of an address never changes.
          'Cache-Control': 'public, max-age=31536000, immutable'
        }).end(req.method === 'HEAD' ? undefined : data);
      }
    } catch (error) {
      console.error('Could not serve an expression:', error);
      refuse(500);
    }
  }
  return true;
}
