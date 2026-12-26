import { db } from './db';

/** What has to be known about a thread at once: whose channel decides about it, and who follows it. */
export type ThreadEntry = { id: string; parent_id: string; name: string; creator_id: string; locked: boolean; archived: boolean; followers: Set<string> };

/** All threads of the server. `models/threads.ts` keeps this up to date with the database. */
const threads = new Map<string, ThreadEntry>();
const byChannel = new Map<string, Set<ThreadEntry>>();

export const findThread = (id: string): ThreadEntry | undefined => threads.get(id);
export const threadsIn = (channelId: string): ReadonlySet<ThreadEntry> => byChannel.get(channelId) ?? new Set();
export const isFollowing = (userId: string, threadId: string): boolean => !!threads.get(threadId)?.followers.has(userId);

export function rememberThread(entry: ThreadEntry): void {
  threads.set(entry.id, entry);
  const siblings = byChannel.get(entry.parent_id);
  if (siblings) siblings.add(entry);
  else byChannel.set(entry.parent_id, new Set([entry]));
}

export function forgetThread(id: string): void {
  const entry = threads.get(id);
  if (!entry) return;
  threads.delete(id);
  const siblings = byChannel.get(entry.parent_id);
  siblings?.delete(entry);
  if (!siblings?.size) byChannel.delete(entry.parent_id);
}

async function load(): Promise<void> {
  const rows = await db.all<Omit<ThreadEntry, 'locked' | 'archived' | 'followers'> & { locked: number; archived: number }>(
    'SELECT t.channel_id AS id, t.parent_id, t.creator_id, t.locked, t.archived, c.name FROM threads t JOIN channels c ON c.id = t.channel_id');
  for (const row of rows) if (!threads.has(row.id)) rememberThread({ ...row, locked: !!row.locked, archived: !!row.archived, followers: new Set() });
  for (const { thread_id, user_id } of await db.all<{ thread_id: string; user_id: string }>('SELECT thread_id, user_id FROM thread_followers')) {
    threads.get(thread_id)?.followers.add(user_id);
  }
}

let loading: Promise<void> | null = null;
/** Resolves when the threads are known. */
export function threadsLoaded(): Promise<void> {
  loading ??= load().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}
