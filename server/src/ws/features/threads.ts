import crypto from 'node:crypto';
import { getAccess, type AccessSnapshot } from '../../access';
import { recordAudit } from '../../audit';
import {
  AUTO_ARCHIVE_MINUTES, DEFAULT_AUTO_ARCHIVE_MINUTES, hasThreads, MAX_PINNED_POSTS, MAX_TAGS_PER_POST, MAX_THREAD_NAME
} from '../../channelRules';
import { filterMessage } from '../../messages/filters';
import {
  archiveIdleThreads, countOpenThreads, countThreadsCreatedSince, createThread, deleteChannel, followThread, getMessageById, getPinnedThreads,
  getThread, getThreads, listThreads, unfollowThread, updateThread, type Channel, type Message, type Thread, type ThreadChanges
} from '../../models';
import { findThread, isFollowing } from '../../threadIndex';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastToChannel, newThreadProblem } from '../shared/channelAccess';
import { deleteStoredFiles, storeFile } from '../shared/files';
import { isId, messageTextProblem, moderatableAuthors } from '../shared/messageTargets';
import { requestIdOf } from '../shared/moderation';
import { discardUploads, findUploads, saveMessage, storeUploads, type StoredUpload } from '../shared/posting';
import { publishMessage } from '../shared/publish';
import { reply } from '../shared/reply';
import { claimSlowmode } from '../shared/slowmode';
import { announceThreads, loadStarters } from '../shared/threads';
import { InputError, withInputErrors } from './channelDetails';

const MAX_OPEN_THREADS = 1000;
const MAX_NEW_THREADS = 10;
const NEW_THREADS_PERIOD_MS = 10 * 60_000;
const PAGE_SIZE = 25;
const MAX_SEARCH_LENGTH = 100;
const MAX_LOOKUP = 50;
const ARCHIVE_CHECK_MS = 60_000;

type Payload = Record<string, unknown> | undefined;
type Input = { client: ClientConnection; userId: string; payload: NonNullable<Payload>; access: AccessSnapshot };

function readThreadName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new InputError('A name is required');
  if (name.length > MAX_THREAD_NAME) throw new InputError(`Names can have up to ${MAX_THREAD_NAME} characters`);
  return name;
}

function readArchiveMinutes(value: unknown): number {
  if (typeof value !== 'number' || !AUTO_ARCHIVE_MINUTES.includes(value)) throw new InputError('Invalid time for archiving');
  return value;
}

function readFlag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new InputError('Invalid thread settings');
  return value;
}

const isIdList = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(isId);

function readTags(value: unknown, forum: Channel): string[] {
  if (!isIdList(value, MAX_TAGS_PER_POST)) throw new InputError(`A post can have up to ${MAX_TAGS_PER_POST} tags`);
  const ids = [...new Set(value)];
  if (ids.some((id) => !forum.tags?.some((tag) => tag.id === id))) throw new InputError('This tag no longer exists');
  if (!ids.length && forum.tag_required && forum.tags?.length) throw new InputError('Choose at least one tag');
  return ids;
}

/** A thread that the member can see, with its channel. To others it looks like one that does not exist. */
async function requireThread({ access, userId }: Input, id: unknown): Promise<{ thread: Thread; channel: Channel }> {
  const thread = isId(id) && findThread(id) && access.can(userId, id, 'view_channel') ? await getThread(id) : undefined;
  const channel = thread && access.channel(thread.parent_id);
  if (!thread || !channel) throw new InputError('Thread not found');
  return { thread, channel };
}

/** Whether somebody may act on a thread as a moderator: their own, or one of a member below their highest role. */
const canModerate = async (access: AccessSnapshot, userId: string, thread: Thread): Promise<boolean> =>
  access.can(userId, thread.id, 'manage_threads') && (await moderatableAuthors(access, userId, [thread.creator_id])).size > 0;

async function readStarter({ access, userId }: Input, channel: Channel, id: unknown): Promise<Message> {
  const message = channel.type === 'text' && isId(id) && access.can(userId, channel.id, 'read_message_history') ? await getMessageById(id) : undefined;
  if (message?.channel_id !== channel.id) throw new InputError('Message not found');
  return message;
}

/** Starts a thread, optionally from a message of the channel, and optionally with a first message. In a forum this is a post, which needs one. */
async function handleCreate(input: Input) {
  const { client, userId, payload, access } = input;
  const channelId = isId(payload.channel_id) ? payload.channel_id : '';
  const channel = access.channel(channelId);
  if (!channel || !access.can(userId, channelId, 'view_channel')) throw new InputError('Channel not found');
  const isPost = channel.type === 'forum';

  const uploadIds = payload.upload_ids ?? [];
  if (!Array.isArray(uploadIds) || !uploadIds.every(isId)) throw new InputError('Upload session not found');
  const uploads = uploadIds.length ? findUploads(userId, [...new Set(uploadIds)]) : [];
  if (typeof uploads === 'string') throw new InputError(uploads);
  if (uploads.some((upload) => upload.channelId !== channelId || upload.kind !== 'message_attachment')) throw new InputError('Upload session not found');

  const id = crypto.randomUUID();
  const stored: StoredUpload[] = [];
  let recorded = false;
  let withMessage = true;
  try {
    const content = typeof payload.content === 'string' ? payload.content.trim() : '';
    withMessage = isPost || !!content || uploads.length > 0;
    const problem = await newThreadProblem(userId, channel, uploads.length > 0, withMessage)
      ?? (withMessage ? messageTextProblem(content, uploads.length > 0) : null);
    if (problem) throw new InputError(problem);
    const name = readThreadName(payload.name);
    const autoArchiveMinutes = payload.auto_archive_minutes === undefined ? DEFAULT_AUTO_ARCHIVE_MINUTES : readArchiveMinutes(payload.auto_archive_minutes);
    const tagIds = isPost ? readTags(payload.tag_ids ?? [], channel) : [];
    const starter = payload.message_id == null ? null : await readStarter(input, channel, payload.message_id);

    if (!access.can(userId, channelId, 'manage_threads') && await countThreadsCreatedSince(userId, Date.now() - NEW_THREADS_PERIOD_MS) >= MAX_NEW_THREADS) {
      throw new InputError(`You created many ${isPost ? 'posts' : 'threads'}. Wait a few minutes`);
    }
    if (await countOpenThreads(channelId) >= MAX_OPEN_THREADS) throw new InputError(`This channel has ${MAX_OPEN_THREADS} open threads. Archive some of them first`);
    const refusal = await filterMessage({ userId, channelId, content: name, fileNames: [], isEdit: false })
      ?? (withMessage ? await filterMessage({ userId, channelId, content, fileNames: uploads.map(({ originalName }) => originalName), isEdit: false }) : null);
    if (refusal) throw new InputError(refusal);
    const tooSoon = withMessage ? await claimSlowmode(userId, channelId) : null;
    if (tooSoon) throw new InputError(tooSoon);

    // The files lie with the thread, before it exists.
    for (const upload of uploads) upload.channelId = id;
    await storeUploads(uploads, stored);
    if (!await createThread({ id, parentId: channelId, name, creatorId: userId, starterMessageId: starter?.id, autoArchiveMinutes, tagIds })) {
      throw new InputError(starter ? 'This message already has a thread' : 'Channel not found');
    }
    await followThread(id, [userId]);
    if (withMessage) {
      const message = await saveMessage({ userId, channelId: id, content, files: stored, onCreated: () => { recorded = true; } });
      if (isPost) await updateThread(id, { starterMessageId: message.id });
      await announceThreads([id]);
      await publishMessage(message);
    } else await announceThreads([id]);
    reply(client, 'thread_created', { request_id: requestIdOf(payload), thread: await getThread(id) });
  } finally {
    if (!recorded && withMessage) {
      await discardUploads(uploads, stored);
      if (findThread(id)) await deleteChannel(id);
    }
  }
}

/** Changes only the fields that are there. */
async function handleUpdate(input: Input) {
  const { client, userId, payload, access } = input;
  const { thread, channel } = await requireThread(input, payload.thread_id);
  const moderates = await canModerate(access, userId, thread);
  // Somebody who may not write there at the moment does not change their threads either.
  const canWrite = access.can(userId, thread.id, 'send_messages');
  const owns = thread.creator_id === userId && canWrite;
  /** Whether something needed the right to manage threads. */
  let moderated = false;
  const needs = (allowed: boolean) => {
    if (allowed) return;
    if (!moderates) throw new InputError(thread.locked ? 'This thread is locked' : 'You cannot change this thread');
    moderated = true;
  };

  const changes: ThreadChanges = {};
  if (payload.name !== undefined) {
    needs(owns);
    changes.name = readThreadName(payload.name);
    const refusal = changes.name === thread.name ? null : await filterMessage({ userId, channelId: thread.parent_id, content: changes.name, fileNames: [], isEdit: true });
    if (refusal) throw new InputError(refusal);
  }
  if (payload.auto_archive_minutes !== undefined) {
    needs(owns);
    changes.auto_archive_minutes = readArchiveMinutes(payload.auto_archive_minutes);
  }
  if (payload.tag_ids !== undefined) {
    needs(owns);
    if (channel.type !== 'forum') throw new InputError('Only posts in forums have tags');
    changes.tagIds = readTags(payload.tag_ids, channel);
  }
  if (payload.archived !== undefined) {
    changes.archived = readFlag(payload.archived);
    // A message would open it as well, so everybody who can write one may do it.
    needs(owns || (!changes.archived && canWrite));
  }
  if (payload.locked !== undefined) {
    needs(false);
    changes.locked = readFlag(payload.locked);
  }
  if (payload.pinned !== undefined) {
    needs(false);
    changes.pinned = readFlag(payload.pinned);
    if (channel.type !== 'forum') throw new InputError('Only posts in forums can be pinned');
    if (changes.pinned && !thread.pinned && (await getPinnedThreads(channel.id)).length >= MAX_PINNED_POSTS) {
      throw new InputError(`A forum can have up to ${MAX_PINNED_POSTS} pinned posts. Unpin another one first`);
    }
  }

  const changed = (['name', 'archived', 'locked', 'pinned', 'auto_archive_minutes'] as const).filter((key) => changes[key] !== undefined && changes[key] !== thread[key]);
  const tagsChanged = !!changes.tagIds && [...changes.tagIds].sort().join() !== [...thread.tag_ids].sort().join();
  if (changed.length || tagsChanged) {
    await updateThread(thread.id, changes);
    await announceThreads([thread.id]);
    if (moderated) {
      const tagNames = (ids: readonly string[]) => ids.map((id) => channel.tags?.find((tag) => tag.id === id)?.name ?? id);
      await recordAudit({
        actorId: userId, action: 'thread.update', targetType: 'thread', targetId: thread.id, targetName: thread.name,
        details: {
          channel_id: channel.id, channel_name: channel.name,
          ...Object.fromEntries(changed.map((key) => [key, { from: thread[key], to: changes[key] }])),
          ...(tagsChanged ? { tags: { from: tagNames(thread.tag_ids), to: tagNames(changes.tagIds!) } } : {})
        }
      });
    }
  }
  reply(client, 'thread_update_success', { request_id: requestIdOf(payload), thread_id: thread.id });
}

async function handleDelete(input: Input) {
  const { client, userId, payload, access } = input;
  const { thread, channel } = await requireThread(input, payload.thread_id);
  if (!await canModerate(access, userId, thread)) {
    throw new InputError(access.can(userId, thread.id, 'manage_threads') ? 'You can only delete threads of members below your highest role' : 'You cannot delete this thread');
  }
  void deleteStoredFiles(await deleteChannel(thread.id));
  await broadcastToChannel(thread.parent_id, { type: 'thread_deleted', payload: { thread_id: thread.id, parent_id: thread.parent_id } });
  await recordAudit({
    actorId: userId, action: 'thread.delete', targetType: 'thread', targetId: thread.id, targetName: thread.name,
    details: { channel_id: channel.id, channel_name: channel.name, creator_id: thread.creator_id, messages: thread.message_count }
  });
  reply(client, 'thread_delete_success', { request_id: requestIdOf(payload), thread_id: thread.id });
}

async function handleFollow(input: Input) {
  const { client, userId, payload } = input;
  const { thread } = await requireThread(input, payload.thread_id);
  if (readFlag(payload.following)) await followThread(thread.id, [userId]);
  else await unfollowThread(thread.id, userId);
  reply(client, 'thread_follow_success', { request_id: requestIdOf(payload), thread_id: thread.id, following: isFollowing(userId, thread.id) });
}

/** One thread, to open it. */
async function handleGet(input: Input) {
  const { client, userId, payload, access } = input;
  const { thread } = await requireThread(input, payload.thread_id);
  const [starter = null] = await loadStarters(access, userId, [thread]);
  reply(client, 'thread', { request_id: requestIdOf(payload), thread, following: isFollowing(userId, thread.id), starter });
}

/** The names behind links to threads. Those that do not exist or that the member cannot see are just not there. */
async function handleLookup({ client, userId, payload, access }: Input) {
  if (!isIdList(payload.ids, MAX_LOOKUP)) throw new InputError('Invalid threads');
  const threads = await getThreads(payload.ids.filter((id) => findThread(id) && access.can(userId, id, 'view_channel')));
  reply(client, 'thread_names', { request_id: requestIdOf(payload), threads });
}

/** The threads of a channel, a page at a time. The pinned ones come with the first page. */
async function handleList({ client, userId, payload, access }: Input) {
  const channel = isId(payload.channel_id) && access.can(userId, payload.channel_id, 'view_channel') ? access.channel(payload.channel_id) : undefined;
  if (!channel || !hasThreads(channel.type)) throw new InputError('Channel not found');
  const { archived, search = '', sort = 'activity', cursor, tag_ids: tagIds = [] } = payload;
  if ((archived !== undefined && typeof archived !== 'boolean') || typeof search !== 'string' || search.length > MAX_SEARCH_LENGTH
    || (sort !== 'activity' && sort !== 'created') || (cursor != null && (typeof cursor !== 'string' || cursor.length > 200)) || !isIdList(tagIds, MAX_TAGS_PER_POST)) {
    throw new InputError('Invalid search');
  }
  const { threads, next } = await listThreads({ parentId: channel.id, archived, search, sort, tagIds, cursor: cursor ?? undefined }, PAGE_SIZE);
  // They are always on top, unless somebody looks for something.
  const pinned = channel.type === 'forum' && !cursor && !search.trim() && !tagIds.length ? await getPinnedThreads(channel.id) : [];
  const all = [...pinned, ...threads];
  const starters = channel.type === 'forum' ? await loadStarters(access, userId, all) : [];
  const now = await getAccess();
  if (!now.can(userId, channel.id, 'view_channel')) throw new InputError('Channel not found');
  reply(client, 'threads_page', {
    request_id: requestIdOf(payload), channel_id: channel.id, threads: all, next,
    following: all.filter(({ id }) => isFollowing(userId, id)).map(({ id }) => id),
    starters: now.can(userId, channel.id, 'read_message_history') ? starters : []
  });
}

/** Archives threads nobody writes in any more, now and every minute. The times are in the database, so a restart changes nothing. */
export async function archiveIdle(): Promise<void> {
  await announceThreads(await archiveIdleThreads(Date.now()));
}
export function startAutoArchive(): void {
  const check = () => { archiveIdle().catch((error) => console.error('Could not archive threads:', error)); };
  check();
  setInterval(check, ARCHIVE_CHECK_MS).unref();
}

const handler = (failure: string, run: (input: Input) => Promise<void>) => (client: ClientConnection, payload: Payload) =>
  withInputErrors(client, failure, async () => {
    const { userId } = client;
    if (userId) await run({ client, userId, payload: payload ?? {}, access: await getAccess() });
  });

const create = handler('Failed to create the thread', handleCreate);

/** Message types this module answers. */
export const threadHandlers: HandlerMap = {
  create_thread: (client, payload) => Array.isArray(payload?.upload_ids) && payload.upload_ids.length ? storeFile(client, () => create(client, payload)) : create(client, payload),
  update_thread: handler('Failed to change the thread', handleUpdate),
  delete_thread: handler('Failed to delete the thread', handleDelete),
  follow_thread: handler('Failed to follow the thread', handleFollow),
  get_thread: handler('Failed to load the thread', handleGet),
  get_thread_names: handler('Failed to load threads', handleLookup),
  get_threads: handler('Failed to load the threads', handleList)
};
