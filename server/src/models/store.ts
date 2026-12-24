import { db } from '../db';
import type { S3StorageConfig } from '../storage/s3Storage';

let persistedS3ConfigResolver: (() => Promise<S3StorageConfig | null>) | null = null;

export const registerPersistedS3ConfigResolver = (resolver: () => Promise<S3StorageConfig | null>) => {
  persistedS3ConfigResolver = resolver;
};

export const getPersistedS3ConfigForMessageSerialization = async (): Promise<S3StorageConfig | null> => {
  if (!persistedS3ConfigResolver) {
    return null;
  }

  return persistedS3ConfigResolver();
};

export const dbAll = db.all;

export const dbGet = db.get;

export const dbRun = async (sql: string, params: unknown[] = []): Promise<void> => { await db.run(sql, params); };
