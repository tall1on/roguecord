import crypto from 'node:crypto';
import { invalidateAccess } from '../access';
import type { ChannelType } from '../channelRules';
import { db, prisma } from '../db';
import { findThread, forgetThread, threadsIn } from '../threadIndex';
import { deleteMessagesWhere } from './messages';
import { dbAll, dbGet, dbRun } from './store';
import { shownName } from './users';
import type { VoiceChannelFields } from './voice';

// --- Categories ---
export interface Category {
  id: string;
  name: string;
  position: number;
}

export const createCategory = async (name: string, position: number = 0): Promise<Category> => {
  const category = await prisma.categories.create({ data: { id: crypto.randomUUID(), name, position } });
  invalidateAccess();
  return category;
};

export const getCategories = async (): Promise<Category[]> => {
  return prisma.categories.findMany({ orderBy: { position: 'asc' } });
};

export const renameCategory = async (id: string, name: string): Promise<boolean> => {
  const { count } = await prisma.categories.updateMany({ where: { id }, data: { name } });
  invalidateAccess();
  return count > 0;
};

export const reorderCategories = async (
  updates: Array<{ id: string; position: number }>
): Promise<void> => {
  if (!updates.length) {
    return;
  }

  await prisma.$transaction(async tx => {
    for (const update of updates) {
      await tx.categories.updateMany({ where: { id: update.id }, data: { position: update.position } });
    }
  });
  invalidateAccess();
};

export const deleteCategory = async (id: string): Promise<void> => {
  await prisma.$transaction([
    prisma.channel_permission_overrides.deleteMany({ where: { target_type: 'category', target_id: id } }),
    prisma.categories.deleteMany({ where: { id } })
  ]);
  invalidateAccess();
};

export const categoryHasChannels = async (id: string): Promise<boolean> => {
  return (await prisma.channels.count({ where: { category_id: id } })) > 0;
};

// --- Channels ---
export type ForumTag = { id: string; name: string; emoji: string | null };

export interface Channel extends VoiceChannelFields {
  id: string;
  category_id: string | null;
  name: string;
  type: ChannelType;
  position: number;
  feed_url: string | null;
  topic: string | null;
  /** How long members wait between two messages. 0 is off. */
  slowmode_seconds: number;
  /** Only means something in forums, like `tags`: 1 if posts need a tag. */
  tag_required: number;
  tags?: ForumTag[];
  /** The channel a thread belongs to. */
  parent_id?: string;
}

export type ChannelChanges = Partial<Pick<Channel, 'name' | 'topic' | 'feed_url' | 'slowmode_seconds' | 'category_id' | 'position'>>;

export const createChannel = async (
  category_id: string | null,
  name: string,
  type: Channel['type'],
  position: number = 0,
  feedUrl: string | null = null
): Promise<Channel> => {
  const channel = await prisma.channels.create({ data: { id: crypto.randomUUID(), category_id, name, type, position, feed_url: feedUrl } }) as unknown as Channel;
  invalidateAccess();
  return channel;
};

/** False if the channel is gone. */
export const updateChannel = async (id: string, changes: ChannelChanges): Promise<boolean> => {
  const { count } = await prisma.channels.updateMany({ where: { id }, data: changes });
  if (changes.slowmode_seconds === 0) await prisma.channel_slowmode.deleteMany({ where: { channel_id: id } });
  invalidateAccess();
  return count > 0;
};

/** When a member last posted in a channel with slowmode, in milliseconds. */
export const getLastSlowmodePost = async (channelId: string, userId: string): Promise<number | null> =>
  (await dbGet<{ posted_at: number }>('SELECT posted_at FROM channel_slowmode WHERE channel_id = ? AND user_id = ?', [channelId, userId]))?.posted_at ?? null;

/**
 * Notes that a member posts now, unless their last post was less than `intervalMs` ago. One statement does both, so of
 * several messages at once only one gets through. A time far in the future comes from a clock that was wrong.
 */
export const claimSlowmodePost = async (channelId: string, userId: string, intervalMs: number): Promise<boolean> => {
  const now = Date.now();
  return (await db.run(`INSERT INTO channel_slowmode (channel_id, user_id, posted_at) VALUES (?, ?, ?)
    ON CONFLICT (channel_id, user_id) DO UPDATE SET posted_at = excluded.posted_at
    WHERE channel_slowmode.posted_at <= ? OR channel_slowmode.posted_at > ?`, [channelId, userId, now, now - intervalMs, now + intervalMs])) > 0;
};

export const getNextChannelPosition = async (categoryId: string | null): Promise<number> => {
  const { _max } = await prisma.channels.aggregate({ where: { category_id: categoryId, type: { not: 'thread' } }, _max: { position: true } });
  return (_max.position ?? -1) + 1;
};

/** Without threads. */
export const getChannels = async (): Promise<Channel[]> => {
  return dbAll<Channel>("SELECT * FROM channels WHERE type <> 'thread' ORDER BY COALESCE(category_id, id) ASC, position ASC, name COLLATE NOCASE ASC");
};

export const getChannelById = async (id: string): Promise<Channel | undefined> => {
  return (await prisma.channels.findUnique({ where: { id } }) as unknown as Channel | null) ?? undefined;
};

export const getRssChannels = async (): Promise<Channel[]> => {
  return dbAll<Channel>(
    "SELECT * FROM channels WHERE type = 'rss' AND feed_url IS NOT NULL AND TRIM(feed_url) != '' ORDER BY position ASC"
  );
};

/** Deletes a channel with its threads, or a single thread. Returns the records of all files in them, whose files the caller removes. */
export const deleteChannel = async (id: string) => {
  // A thread has none, so this is also the way to delete one of them.
  const ids = `(SELECT ? UNION ALL SELECT channel_id FROM threads WHERE parent_id = ?)`;
  const attachments = await deleteMessagesWhere(`channel_id IN ${ids}`, [id, id]);
  const files = await getFolderChannelFiles(id);
  await prisma.$transaction([
    prisma.rss_channel_items.deleteMany({ where: { channel_id: id } }),
    prisma.folder_channel_files.deleteMany({ where: { channel_id: id } }),
    prisma.$executeRawUnsafe(`DELETE FROM channel_read_states WHERE channel_id IN ${ids}`, id, id),
    prisma.$executeRawUnsafe(`DELETE FROM channel_slowmode WHERE channel_id IN ${ids}`, id, id),
    prisma.channel_permission_overrides.deleteMany({ where: { target_type: 'channel', target_id: id } }),
    // Triggers delete what belongs to these rows in other tables.
    prisma.$executeRawUnsafe(`DELETE FROM channels WHERE id IN ${ids}`, id, id)
  ]);
  for (const thread of [...threadsIn(id)]) forgetThread(thread.id);
  if (findThread(id)) forgetThread(id);
  else invalidateAccess();
  return [...attachments, ...files];
};

export const reorderChannels = async (
  updates: Array<{ id: string; category_id: string | null; position: number }>
): Promise<void> => {
  if (!updates.length) {
    return;
  }

  await prisma.$transaction(async tx => {
    for (const update of updates) {
      await tx.channels.updateMany({
        where: { id: update.id }, data: { category_id: update.category_id, position: update.position }
      });
    }
  });
  invalidateAccess();
};

export interface FolderChannelFile {
  id: string;
  channel_id: string;
  original_name: string;
  storage_name: string;
  storage_provider: 'data_dir' | 's3';
  storage_key: string | null;
  mime_type: string | null;
  size_bytes: number;
  uploader_user_id: string;
  migrated_to_s3_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FolderChannelFileWithUploader extends FolderChannelFile {
  uploader_username: string;
}

export const createFolderChannelFile = async (input: {
  channelId: string;
  originalName: string;
  storageName: string;
  storageProvider?: 'data_dir' | 's3';
  storageKey?: string | null;
  mimeType?: string | null;
  sizeBytes: number;
  uploaderUserId: string;
}): Promise<FolderChannelFile> => {
  const id = crypto.randomUUID();
  await dbRun(
    `
      INSERT INTO folder_channel_files (
        id,
        channel_id,
        original_name,
        storage_name,
        storage_provider,
        storage_key,
        mime_type,
        size_bytes,
        uploader_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      id,
      input.channelId,
      input.originalName,
      input.storageName,
      input.storageProvider || 'data_dir',
      input.storageKey || null,
      input.mimeType || null,
      input.sizeBytes,
      input.uploaderUserId
    ]
  );

  return (await getFolderChannelFileById(id))!;
};

export const getFolderChannelFiles = async (channelId: string): Promise<FolderChannelFileWithUploader[]> => {
  return await dbAll<FolderChannelFileWithUploader>(
    `
      SELECT
        f.*,
        ${shownName('u')} AS uploader_username
      FROM folder_channel_files f
      INNER JOIN users u ON u.id = f.uploader_user_id
      WHERE f.channel_id = ?
      ORDER BY f.created_at DESC, f.rowid DESC
    `,
    [channelId]
  );
};

export const getFolderChannelFileById = async (fileId: string): Promise<FolderChannelFile | undefined> => {
  return await dbGet<FolderChannelFile>('SELECT * FROM folder_channel_files WHERE id = ?', [fileId]);
};

export const getAllFolderChannelFiles = async (): Promise<FolderChannelFile[]> => {
  return await dbAll<FolderChannelFile>('SELECT * FROM folder_channel_files ORDER BY created_at ASC, id ASC');
};

export const deleteFolderChannelFileById = async (fileId: string): Promise<void> => {
  await dbRun('DELETE FROM folder_channel_files WHERE id = ?', [fileId]);
};

export const updateFolderChannelFileStorage = async (input: {
  fileId: string;
  storageProvider: 'data_dir' | 's3';
  storageKey: string | null;
  migratedToS3At: string | null;
}): Promise<void> => {
  await dbRun(
    `
      UPDATE folder_channel_files
      SET storage_provider = ?,
          storage_key = ?,
          migrated_to_s3_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `,
    [input.storageProvider, input.storageKey, input.migratedToS3At, input.fileId]
  );
};

export const reserveRssItem = async (
  channelId: string,
  itemKey: string,
  contentFingerprint: string | null = null
): Promise<boolean> => {
  return (await db.run(
    'INSERT OR IGNORE INTO rss_channel_items (channel_id, item_key, content_fingerprint, message_id) VALUES (?, ?, ?, NULL)',
    [channelId, itemKey, contentFingerprint]
  )) > 0;
};

export const completeRssItem = async (channelId: string, itemKey: string, messageId: string): Promise<void> => {
  await dbRun(
    'UPDATE rss_channel_items SET message_id = ? WHERE channel_id = ? AND item_key = ?',
    [messageId, channelId, itemKey]
  );
};

export const releaseRssItemReservation = async (channelId: string, itemKey: string): Promise<void> => {
  await dbRun('DELETE FROM rss_channel_items WHERE channel_id = ? AND item_key = ?', [channelId, itemKey]);
};
