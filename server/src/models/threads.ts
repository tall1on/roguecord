import crypto from 'node:crypto';
import { getAccess, invalidateAccess } from '../access';
import { prisma } from '../db';
import { sqlStore } from '../sql';
import { findThread, rememberThread, threadsIn, threadsLoaded } from '../threadIndex';
import { threadFollowed } from '../signals';
import type { ForumTag } from './channels';
import { latestMessage } from './messages';
import { dbAll, dbGet } from './store';

/** A thread the way clients get it. Everybody who can see its channel gets the same. */
export interface Thread {
  id: string;
  parent_id: string;
  name: string;
  creator_id: string;
  /** The message of the channel it belongs to, or the first message of a post in a forum. */
  starter_message_id: string | null;
  /** Times are milliseconds since 1970. */
  created_at: number;
  last_activity_at: number;
  message_count: number;
  archived: boolean;
  auto_archive_minutes: number;
  locked: boolean;
  pinned: boolean;
  tag_ids: string[];
}

type ThreadRow = Omit<Thread, 'archived' | 'locked' | 'pinned' | 'tag_ids'> & { archived: number; locked: number; pinned: number; tags: string };

const SELECT_THREADS = `SELECT t.channel_id AS id, t.parent_id, c.name, t.creator_id, t.starter_message_id, t.created_at, t.last_activity_at, t.message_count,
  t.archived, t.auto_archive_minutes, t.locked, t.pinned_at IS NOT NULL AS pinned,
  (SELECT json_group_array(tag_id) FROM thread_tags WHERE thread_id = t.channel_id) AS tags
  FROM threads t CROSS JOIN channels c ON c.id = t.channel_id`;

const toThread = ({ tags, archived, locked, pinned, ...row }: ThreadRow): Thread =>
  ({ ...row, archived: !!archived, locked: !!locked, pinned: !!pinned, tag_ids: JSON.parse(tags) });
const readThreads = async (rest: string, params: unknown[]): Promise<Thread[]> => (await dbAll<ThreadRow>(`${SELECT_THREADS} ${rest}`, params)).map(toThread);

/** Those that still exist, in no particular order. */
export const getThreads = (ids: readonly string[]): Promise<Thread[]> =>
  ids.length ? readThreads('WHERE t.channel_id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]) : Promise.resolve([]);
export const getThread = async (id: string): Promise<Thread | undefined> => (await getThreads([id]))[0];

/** By the message they were started from. The first message of a post in a forum is not one of those. */
export const getThreadsOfMessages = async (messages: readonly { id: string; channel_id: string }[]): Promise<Map<string, Thread>> => {
  const starters = messages.filter((message) => threadsIn(message.channel_id).size).map(({ id }) => id);
  if (!starters.length) return new Map();
  const threads = await readThreads('WHERE t.starter_message_id IN (SELECT value FROM json_each(?))', [JSON.stringify(starters)]);
  return new Map(threads.map((thread) => [thread.starter_message_id!, thread]));
};

const insertTags = (store: ReturnType<typeof sqlStore>, threadId: string, tagIds: readonly string[]) => tagIds.length
  ? store.run('INSERT OR IGNORE INTO thread_tags (thread_id, tag_id) SELECT ?, value FROM json_each(?)', [threadId, JSON.stringify(tagIds)])
  : Promise.resolve(0);

export type NewThread = {
  id?: string;
  parentId: string;
  name: string;
  creatorId: string;
  starterMessageId?: string | null;
  autoArchiveMinutes: number;
  tagIds?: readonly string[];
};

/** Null if the channel is gone, or if the message has a thread already. The creator does not follow it yet. */
export const createThread = async ({ id = crypto.randomUUID(), parentId, name, creatorId, starterMessageId = null, autoArchiveMinutes, tagIds = [] }: NewThread): Promise<Thread | null> => {
  await threadsLoaded();
  const now = Date.now();
  const created = await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    const added = await store.run(`INSERT INTO threads (channel_id, parent_id, creator_id, starter_message_id, created_at, last_activity_at, auto_archive_minutes)
      SELECT ?, id, ?, ?, ?, ?, ? FROM channels WHERE id = ? AND NOT EXISTS (SELECT 1 FROM threads WHERE starter_message_id = ?)`,
    [id, creatorId, starterMessageId, now, now, autoArchiveMinutes, parentId, starterMessageId]);
    if (!added) return false;
    await store.run("INSERT INTO channels (id, name, type) VALUES (?, ?, 'thread')", [id, name]);
    await insertTags(store, id, tagIds);
    return true;
  });
  if (!created) return null;
  rememberThread({ id, parent_id: parentId, name, creator_id: creatorId, locked: false, archived: false, followers: new Set() });
  return (await getThread(id)) ?? null;
};

export type ThreadChanges = Partial<Pick<Thread, 'name' | 'archived' | 'auto_archive_minutes' | 'locked' | 'pinned'>> & { tagIds?: readonly string[]; starterMessageId?: string };

export const updateThread = async (id: string, { name, tagIds, ...changes }: ThreadChanges): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    if (name !== undefined) await store.run('UPDATE channels SET name = ? WHERE id = ?', [name, id]);
    if (changes.archived !== undefined) {
      // One that is opened again gets its whole time again.
      await store.run('UPDATE threads SET archived = ?, last_activity_at = CASE WHEN ? THEN last_activity_at ELSE max(last_activity_at, ?) END WHERE channel_id = ?',
        [Number(changes.archived), Number(changes.archived), Date.now(), id]);
    }
    if (changes.auto_archive_minutes !== undefined) await store.run('UPDATE threads SET auto_archive_minutes = ? WHERE channel_id = ?', [changes.auto_archive_minutes, id]);
    if (changes.locked !== undefined) await store.run('UPDATE threads SET locked = ? WHERE channel_id = ?', [Number(changes.locked), id]);
    if (changes.pinned !== undefined) await store.run('UPDATE threads SET pinned_at = ? WHERE channel_id = ?', [changes.pinned ? Date.now() : null, id]);
    if (changes.starterMessageId !== undefined) await store.run('UPDATE threads SET starter_message_id = ? WHERE channel_id = ?', [changes.starterMessageId, id]);
    if (tagIds) {
      await store.run('DELETE FROM thread_tags WHERE thread_id = ?', [id]);
      await insertTags(store, id, tagIds);
    }
  });
  const entry = findThread(id);
  if (!entry) return;
  if (name !== undefined) entry.name = name;
  if (changes.locked !== undefined) entry.locked = changes.locked;
  if (changes.archived) entry.archived = true;
  else if (changes.archived === false) await reopenForFollowers(id);
};

async function announceFollowers(threadId: string, userIds: Iterable<string>, following: boolean) {
  const thread = await getThread(threadId);
  const access = await getAccess();
  const informed = [...userIds].filter((id) => access.can(id, threadId, 'view_channel'));
  if (thread && informed.length) threadFollowed.emit({ thread, userIds: informed, following });
}

/** Has to be called when a thread was opened again: its followers only know the open ones. */
export const reopenForFollowers = async (threadId: string): Promise<void> => {
  const entry = findThread(threadId);
  if (!entry?.archived) return;
  entry.archived = false;
  await announceFollowers(threadId, entry.followers, true);
};

/** For those who follow it already nothing changes. For the others, what was written so far counts as read. */
export const followThread = async (threadId: string, userIds: readonly string[]): Promise<void> => {
  const entry = findThread(threadId);
  const added = entry ? [...new Set(userIds)].filter((id) => !entry.followers.has(id)) : [];
  if (!entry || !added.length) return;
  const users = JSON.stringify(added);
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    await store.run('INSERT OR IGNORE INTO thread_followers (user_id, thread_id) SELECT value, channel_id FROM json_each(?), threads WHERE channel_id = ?', [users, threadId]);
    await store.run(`INSERT OR IGNORE INTO channel_read_states (user_id, channel_id, last_read_message_id, last_read_message_created_at)
      SELECT value, ?, ${latestMessage('id', '?')}, ${latestMessage('created_at', '?')} FROM json_each(?)`, [threadId, threadId, threadId, users]);
  });
  for (const id of added) entry.followers.add(id);
  await announceFollowers(threadId, added, true);
};

export const unfollowThread = async (threadId: string, userId: string): Promise<void> => {
  const entry = findThread(threadId);
  if (!entry?.followers.delete(userId)) return;
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    for (const [table, column] of [['thread_followers', 'thread_id'], ['channel_read_states', 'channel_id'], ['mention_recipients', 'channel_id']]) {
      await store.run(`DELETE FROM ${table} WHERE user_id = ? AND ${column} = ?`, [userId, threadId]);
    }
  });
  await announceFollowers(threadId, [userId], false);
};

/** For somebody who is gone for good. */
export const unfollowAllThreads = async (userId: string): Promise<void> => {
  for (const { thread_id } of await dbAll<{ thread_id: string }>('SELECT thread_id FROM thread_followers WHERE user_id = ?', [userId])) await unfollowThread(thread_id, userId);
};

/** The followed threads that belong in the channel list: open ones, and archived ones in `unreadIds`. Optionally only those of some channels. */
export const getFollowedThreads = async (userId: string, unreadIds: ReadonlySet<string>, channelIds?: readonly string[]): Promise<Thread[]> => {
  const threads = await readThreads(`WHERE t.channel_id IN (SELECT thread_id FROM thread_followers WHERE user_id = ?)
    ${channelIds ? 'AND t.parent_id IN (SELECT value FROM json_each(?))' : ''}`, [userId, ...(channelIds ? [JSON.stringify(channelIds)] : [])]);
  return threads.filter(({ id, archived }) => !archived || unreadIds.has(id));
};

export type ThreadQuery = {
  parentId: string;
  archived?: boolean;
  search?: string;
  /** Threads have to have all of these. */
  tagIds: readonly string[];
  sort: 'activity' | 'created';
  /** `next` of the previous page. */
  cursor?: string;
};

const fold = (text: string) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
const SORT_COLUMNS = { activity: 'last_activity_at', created: 'created_at' } as const;

/** Exported for the test that looks at how the database answers it. */
export const buildThreadQuery = ({ parentId, archived, search, tagIds, sort, cursor }: ThreadQuery, limit: number): { sql: string; params: unknown[] } => {
  const column = SORT_COLUMNS[sort];
  const words = fold(search ?? '').split(/\s+/).filter(Boolean);
  // Pinned posts have a place of their own, unless somebody looks for something.
  const where = ['t.parent_id = ?', ...(words.length || tagIds.length ? [] : ['t.pinned_at IS NULL'])];
  const params: unknown[] = [parentId];
  const add = (condition: string, ...values: unknown[]) => { where.push(condition); params.push(...values); };
  if (archived !== undefined) add('t.archived = ?', Number(archived));
  if (words.length) {
    // The names are in memory anyway, and SQLite only knows upper and lower case of English letters.
    const ids = [...threadsIn(parentId)].filter(({ name }) => { const text = fold(name); return words.every((word) => text.includes(word)); }).map(({ id }) => id);
    add('+t.channel_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  }
  for (const id of tagIds) add('EXISTS (SELECT 1 FROM thread_tags WHERE thread_id = t.channel_id AND tag_id = ?)', id);
  const [, value, id] = /^(\d{1,16})\|(.{1,128})$/.exec(cursor ?? '') ?? [];
  if (value) add(`(t.${column}, t.channel_id) < (?, ?)`, Number(value), id);
  return { sql: `WHERE ${where.join(' AND ')} ORDER BY t.${column} DESC, t.channel_id DESC LIMIT ?`, params: [...params, limit + 1] };
};
export const threadQuerySql = (rest: string) => `${SELECT_THREADS} ${rest}`;

/** Threads of a channel, a page at a time. Without a search, the pinned ones are left out. */
export const listThreads = async (query: ThreadQuery, limit: number): Promise<{ threads: Thread[]; next: string | null }> => {
  const { sql, params } = buildThreadQuery(query, limit);
  const found = await readThreads(sql, params);
  const threads = found.slice(0, limit);
  const last = threads.at(-1);
  return { threads, next: found.length > limit && last ? `${last[SORT_COLUMNS[query.sort]]}|${last.id}` : null };
};

/** The last pinned first. */
export const getPinnedThreads = (parentId: string): Promise<Thread[]> =>
  readThreads('WHERE t.parent_id = ? AND t.pinned_at IS NOT NULL ORDER BY t.pinned_at DESC', [parentId]);

export const countOpenThreads = async (parentId: string): Promise<number> =>
  (await dbGet<{ count: number }>('SELECT COUNT(*) AS count FROM threads WHERE parent_id = ? AND archived = 0', [parentId]))!.count;

export const countThreadsCreatedSince = async (creatorId: string, since: number): Promise<number> =>
  (await dbGet<{ count: number }>('SELECT COUNT(*) AS count FROM threads WHERE creator_id = ? AND created_at > ?', [creatorId, since]))!.count;

/** Archives the threads in which nobody wrote for long enough. Pinned posts stay. Returns their ids. */
export const archiveIdleThreads = async (now: number): Promise<string[]> => {
  const idle: string[] = [];
  for (const { minutes } of await dbAll<{ minutes: number }>('SELECT DISTINCT auto_archive_minutes AS minutes FROM threads WHERE archived = 0')) {
    const rows = await dbAll<{ id: string }>(`UPDATE threads SET archived = 1
      WHERE archived = 0 AND auto_archive_minutes = ? AND last_activity_at <= ? AND pinned_at IS NULL RETURNING channel_id AS id`, [minutes, now - minutes * 60_000]);
    idle.push(...rows.map(({ id }) => id));
  }
  for (const id of idle) {
    const entry = findThread(id);
    if (entry) entry.archived = true;
  }
  return idle;
};

/** Replaces the tags of a forum. Tags with a known id stay on their posts, those that are missing disappear from them. */
export const updateForum = async (channelId: string, changes: { tags?: readonly ForumTag[]; tagRequired?: boolean }): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    const store = sqlStore(tx);
    if (changes.tagRequired !== undefined) await store.run("UPDATE channels SET tag_required = ? WHERE id = ? AND type = 'forum'", [Number(changes.tagRequired), channelId]);
    if (!changes.tags) return;
    await store.run('DELETE FROM forum_tags WHERE channel_id = ? AND id NOT IN (SELECT value FROM json_each(?))', [channelId, JSON.stringify(changes.tags.map(({ id }) => id))]);
    for (const [position, { id, name, emoji }] of changes.tags.entries()) {
      await store.run(`INSERT INTO forum_tags (id, channel_id, name, emoji, position) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, emoji = excluded.emoji, position = excluded.position`, [id, channelId, name, emoji, position]);
    }
  });
  invalidateAccess();
};
