import { getAccess, type AccessSnapshot } from '../../access';
import { hasMessages, hasThreads } from '../../channelRules';
import { getThreads, isMessageContentKind, searchMessages } from '../../models';
import { findThread, threadsIn } from '../../threadIndex';
import type { ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { sendError } from '../shared/channelAccess';
import { isId, toClientMessages } from '../shared/messageTargets';

const SEARCH_PAGE_SIZE = 25;
const MAX_SEARCH_LENGTH = 200;

type SearchPayload = {
  request_id?: unknown; query?: unknown; channel_id?: unknown; author_id?: unknown; has?: unknown; after?: unknown; before?: unknown; cursor?: unknown;
};

const mayRead = (access: AccessSnapshot, userId: string, channelId: string) =>
  access.can(userId, channelId, 'view_channel') && access.can(userId, channelId, 'read_message_history');

/** An ISO time as the database writes it. Undefined if there is none, null if it is not a time. */
const parseTime = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString().slice(0, 19).replace('T', ' ');
};

const optionalId = (value: unknown): string | null | undefined =>
  value === undefined || value === null || value === '' ? undefined : isId(value) ? value : null;

const answerSearch = async (client: ClientConnection, payload: SearchPayload) => {
  const { userId } = client;
  if (!userId) return;
  const text = payload?.query ?? '';
  const channelId = optionalId(payload?.channel_id);
  const authorId = optionalId(payload?.author_id);
  const after = parseTime(payload?.after);
  const before = parseTime(payload?.before);
  const has = payload?.has ?? [];
  const cursor = payload?.cursor ?? undefined;
  if (typeof text !== 'string' || channelId === null || authorId === null || after === null || before === null
    || !Array.isArray(has) || has.length > 3 || !has.every(isMessageContentKind)
    || (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 200))) {
    return sendError(client, 'Invalid search');
  }
  if (text.length > MAX_SEARCH_LENGTH) return sendError(client, `A search can have at most ${MAX_SEARCH_LENGTH} characters`);
  if (!text.trim() && !authorId && !has.length && !after && !before) return sendError(client, 'Enter something to search for');

  const access = await getAccess();
  // A channel is searched with its threads.
  const channelIds = (channelId ? [access.channel(channelId)].filter((channel) => channel !== undefined) : access.channels)
    .filter(({ id, type }) => (hasMessages(type) || hasThreads(type)) && mayRead(access, userId, id))
    .flatMap(({ id, type }) => [...(hasMessages(type) && (type !== 'thread' || client.threads) ? [id] : []), ...(client.threads ? [...threadsIn(id)].map((thread) => thread.id) : [])]);
  const { rows, next } = await searchMessages({ text, channelIds, authorId, has, after, before, cursor }, SEARCH_PAGE_SIZE);
  const found = await toClientMessages(rows, { embeds: false });
  const threads = await getThreads([...new Set(found.map((message) => message.channel_id))].filter(findThread));
  // Permissions can have changed while the database was busy.
  const now = await getAccess();
  client.ws.send(JSON.stringify({
    type: 'search_results',
    payload: {
      request_id: typeof payload.request_id === 'string' ? payload.request_id.slice(0, 64) : null,
      messages: found.filter((message) => mayRead(now, userId, message.channel_id)),
      // Apps know only some of the threads, and need their names.
      ...(threads.length ? { threads: threads.filter(({ id }) => mayRead(now, userId, id)) } : {}),
      next
    }
  }));
};

/** One search at a time for each client. While one runs, only the newest of the others waits; nobody needs the rest. */
const running = new WeakMap<ClientConnection, { waiting: SearchPayload | null }>();

const handleSearchMessages = async (client: ClientConnection, payload: SearchPayload) => {
  const active = running.get(client);
  if (active) {
    active.waiting = payload;
    return;
  }
  const state = { waiting: payload as SearchPayload | null };
  running.set(client, state);
  try {
    while (state.waiting) {
      const current = state.waiting;
      state.waiting = null;
      await answerSearch(client, current);
    }
  } finally {
    running.delete(client);
  }
};

export const messageSearchHandlers: HandlerMap = { search_messages: handleSearchMessages };
