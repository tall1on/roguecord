import { computed, ref, shallowRef, type Ref } from 'vue';
import { threadPermissions } from '../../utils/channelRules';
import type { ServerPermission } from '../../utils/serverPermissions';
import type { SocketWait } from './socketWait';
import type { Channel, MessageHandlers, Thread } from './types';

type ThreadsContext = {
  /** The channels of the server, without threads. */
  serverChannels: Ref<Channel[]>;
  canInServerChannel: (channelId: string | null | undefined, permission: ServerPermission) => boolean;
  request: SocketWait['request'];
  /** For threads that were followed, seen again or left. */
  onUnread: (threadId: string) => void;
  onRead: (threadId: string) => void;
  /** For threads that do not exist anymore, or not for this member. `parentId` is their channel. */
  onGone: (threadIds: string[], parentId: string) => void;
  /** A message shows the thread that was started from it. */
  onChanged: (thread: Thread) => void;
  onDeleted: (threadId: string, parentId: string) => void;
};

const MAX_LOOKUP = 50;
const NOT_FOUND = 'Thread not found';

/** A thread is a channel for everything that shows and writes messages. What it does not have comes from its channel. */
const toChannel = (thread: Thread, parent: Channel): Channel => ({
  id: thread.id,
  name: thread.name,
  type: 'thread',
  category_id: null,
  position: 0,
  parent_id: parent.id,
  slowmode_seconds: parent.slowmode_seconds,
  locked: thread.locked,
  archived: thread.archived
});
const CHANNEL_FIELDS = Object.keys(toChannel({} as Thread, {} as Channel)) as (keyof Channel)[];

/**
 * The threads this app knows: those the member follows, and those that were opened or named somewhere. They are only
 * there while their channel is, so that they disappear with it everywhere.
 */
export const useThreads = ({ serverChannels, canInServerChannel, request, onUnread, onRead, onGone, onChanged, onDeleted }: ThreadsContext) => {
  const threads = shallowRef<ReadonlyMap<string, Thread>>(new Map());
  const followedThreadIds = shallowRef<ReadonlySet<string>>(new Set());
  /** Whether the server has threads and forums. */
  const hasThreadSupport = ref(false);

  const threadChannels = computed<Channel[]>((before = []) => {
    const parents = new Map(serverChannels.value.map((channel) => [channel.id, channel]));
    const next = [...threads.value.values()].flatMap((thread) => {
      const parent = parents.get(thread.parent_id);
      return parent ? [toChannel(thread, parent)] : [];
    });
    // A new message changes the thread, but nothing that the lists of channels show.
    const isSame = next.length === before.length && next.every((channel, index) => CHANNEL_FIELDS.every((key) => channel[key] === before[index]![key]));
    return isSame ? before : next;
  });

  const rememberThreads = (list: readonly Thread[]) => {
    if (list.length) threads.value = new Map([...threads.value, ...list.map((thread) => [thread.id, thread] as const)]);
  };
  const setFollowed = (ids: readonly string[], following: boolean) => {
    const next = new Set(followedThreadIds.value);
    for (const id of ids) if (following) next.add(id); else next.delete(id);
    followedThreadIds.value = next;
  };

  const forgetThreads = (ids: readonly string[], parentId: string) => {
    if (!ids.length) return;
    const gone = new Set(ids);
    threads.value = new Map([...threads.value].filter(([id]) => !gone.has(id)));
    setFollowed(ids, false);
    onGone([...ids], parentId);
  };
  const threadsOf = (channelId: string) => [...threads.value.values()].filter((thread) => thread.parent_id === channelId);
  const forgetThreadsOf = (channelId: string) => forgetThreads(threadsOf(channelId).map(({ id }) => id), channelId);

  /** Those that were asked for already, so that a link to a deleted thread is not asked for again and again. */
  const asked = new Set<string>();
  let wanted: string[] = [];

  let requests = 0;
  const lookUp = async (ids: string[]) => {
    const request_id = `names:${++requests}`;
    try {
      const found = await request('get_thread_names', { request_id, ids }, ({ type, payload }) =>
        type === 'thread_names' && payload.request_id === request_id ? new Set((payload.threads as Thread[]).map(({ id }) => id)) : null);
      for (const id of ids) {
        const thread = threads.value.get(id);
        if (thread && !found.has(id)) forgetThreads([id], thread.parent_id);
      }
    } catch {
      for (const id of ids) asked.delete(id);
    }
  };
  /** Finds out the name of a thread that a message links to. */
  const askForThread = (id: string) => {
    if (!hasThreadSupport.value || asked.has(id) || threads.value.has(id)) return;
    asked.add(id);
    if (!wanted.length) {
      setTimeout(() => {
        const ids = wanted;
        wanted = [];
        for (let start = 0; start < ids.length; start += MAX_LOOKUP) void lookUp(ids.slice(start, start + MAX_LOOKUP));
      });
    }
    wanted.push(id);
  };

  /** Gets a thread by its id, and with it the message it began with. Null if there is none for this member. */
  const loadThread = async (id: string): Promise<{ thread: Thread; starter: unknown } | null> => {
    if (!hasThreadSupport.value) return null;
    const request_id = `thread:${++requests}`;
    try {
      return await request('get_thread', { request_id, thread_id: id }, ({ type, payload }) =>
        type === 'thread' && payload.request_id === request_id ? payload as { thread: Thread; starter: unknown } : null);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== NOT_FOUND) throw error;
      const known = threads.value.get(id);
      if (known) forgetThreads([id], known.parent_id);
      return null;
    }
  };

  /** Has to be called after the channels were replaced. */
  const applyThreadList = (payload: any) => {
    hasThreadSupport.value = Array.isArray(payload.threads);
    const listed: Thread[] = hasThreadSupport.value ? payload.threads : [];
    const channelIds = new Set(serverChannels.value.map(({ id }) => id));
    const kept = [...threads.value.values()].filter((thread) => channelIds.has(thread.parent_id));
    threads.value = new Map([...kept, ...listed].map((thread) => [thread.id, thread]));
    followedThreadIds.value = new Set(listed.map(({ id }) => id));
    asked.clear();
    // They can be gone or have another name by now.
    const others = kept.map(({ id }) => id).filter((id) => !followedThreadIds.value.has(id));
    if (hasThreadSupport.value) for (let start = 0; start < others.length; start += MAX_LOOKUP) void lookUp(others.slice(start, start + MAX_LOOKUP));
  };

  /** What somebody may do in a thread comes from its channel alone. */
  const canInChannel = (channelId: string | null | undefined, permission: ServerPermission): boolean => {
    const thread = threads.value.get(channelId ?? '');
    return thread
      ? threadPermissions({ has: (wantedPermission) => canInServerChannel(thread.parent_id, wantedPermission) }, thread).has(permission)
      : canInServerChannel(channelId, permission);
  };

  const handlers: MessageHandlers = {
    thread: ({ thread, following }: { thread: Thread; following: boolean }) => {
      rememberThreads([thread]);
      setFollowed([thread.id], following);
    },
    thread_created: ({ thread }: { thread: Thread }) => rememberThreads([thread]),
    thread_names: ({ threads: found }: { threads: Thread[] }) => rememberThreads(found),
    search_results: ({ threads: found }: { threads?: Thread[] }) => { if (Array.isArray(found)) rememberThreads(found); },
    threads_page: ({ threads: page, following }: { threads: Thread[]; following: string[] }) => {
      const followed = new Set(following);
      setFollowed(page.map(({ id }) => id).filter((id) => !followed.has(id)), false);
      setFollowed(following, true);
      rememberThreads(page.filter(({ id }) => threads.value.has(id) || followed.has(id)));
    },
    thread_updated: ({ thread }: { thread: Thread }) => {
      if (threads.value.has(thread.id)) rememberThreads([thread]);
      onChanged(thread);
    },
    thread_followed: ({ thread, following }: { thread: Thread; following: boolean }) => {
      if (following || threads.value.has(thread.id)) rememberThreads([thread]);
      setFollowed([thread.id], following);
      if (!following) onRead(thread.id);
    },
    followed_threads: ({ threads: found, unreadStates }: { threads: Thread[]; unreadStates: { channel_id: string; unread: unknown }[] }) => {
      rememberThreads(found);
      setFollowed(found.map(({ id }) => id), true);
      for (const { channel_id, unread } of unreadStates) if (unread) onUnread(channel_id);
    },
    thread_deleted: ({ thread_id, parent_id }: { thread_id: string; parent_id: string }) => {
      if (threads.value.has(thread_id)) forgetThreads([thread_id], parent_id);
      onDeleted(thread_id, parent_id);
    }
  };

  const resetThreads = () => {
    threads.value = new Map();
    followedThreadIds.value = new Set();
    hasThreadSupport.value = false;
    asked.clear();
    wanted = [];
  };

  return {
    threads, followedThreadIds, hasThreadSupport, threadChannels, rememberThreads, askForThread, loadThread,
    forgetThreadsOf, applyThreadList, canInChannel, resetThreads, handlers
  };
};
