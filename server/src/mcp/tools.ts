import type { WebSocket } from 'ws';
import { getAccess, type AccessSnapshot } from '../access';
import { hasMessages, hasThreads, MAX_THREAD_NAME } from '../channelRules';
import { readCustomEmoji } from '../expressions/rules';
import { MAX_MESSAGE_LENGTH } from '../messageText';
import { embedText, type RichEmbed } from '../messages/richEmbeds';
import { getMessageReactionSummary, getServer, getUsers, hydrateUsersWithServerRoles, type Channel, type Message, type Thread, type User } from '../models';
import { ALL_USERS_ROLE_KEY } from '../permissions';
import { createRateLimit } from '../rateLimit';
import { findThread } from '../threadIndex';
import { type ClientConnection, connectionManager } from '../ws/connectionManager';
import { handleMessage } from '../ws/handlers';
import { writingProblem } from '../ws/shared/channelAccess';
import { serializeMemberForViewer } from '../ws/shared/members';
import { argumentProblem, type InputSchema, type Property } from './arguments';
import { GUEST_ID } from './guest';
import type { ToolAnswer } from './protocol';

const MAX_MEMBERS = 100;
/** Reading is cheap, but nobody wants an assistant that floods a channel. */
const writes = createRateLimit({ max: 30, windowMs: 60_000 });

/** What an assistant did wrong, in words that help it to do better. */
class ToolProblem extends Error {}

type Caller = { userId: string; address: string | undefined };
type Input = Record<string, any>;
type Tool = {
  definition: { name: string; title: string; description: string; inputSchema: InputSchema; annotations: object };
  writes: boolean;
  /** Not for assistants without a token. */
  botsOnly: boolean;
  run(caller: Caller, input: Input): Promise<object>;
};

/**
 * Does what the app of a member does, through the same handlers, so that every rule of the server also holds here.
 * The connection only exists for this one message: it is not online and receives nothing that is meant for all.
 */
async function ask(caller: Caller, type: string, payload: object, answer: string): Promise<any> {
  const answers: Array<{ type: string; payload: any }> = [];
  const socket = { readyState: 1, send: (text: string) => { answers.push(JSON.parse(text)); }, close() {} };
  const client: ClientConnection = {
    ws: socket as unknown as WebSocket, userId: caller.userId, ipAddress: caller.address, isBot: true, threads: true, isAlive: true
  };
  await handleMessage(client, JSON.stringify({ type, payload }));
  const found = answers.find((entry) => entry.type === answer);
  if (found) return found.payload;
  throw new ToolProblem(answers.find((entry) => entry.type === 'error')?.payload.message ?? 'The server did not answer');
}

// --- What assistants get to see ---

type ShownMessage = Message & {
  user: User; webhook?: { name: string }; rich_embeds?: RichEmbed[]; thread?: Thread;
};

/** The database has UTC without saying so. */
const isoTime = (time: string) => `${time.replace(' ', 'T')}Z`;
const listed = <T>(items: readonly T[] | undefined): T[] | undefined => items?.length ? [...items] : undefined;

/** Fields without a value are left out, because assistants pay for every word. */
const showMessage = ({ id, user, webhook, content, created_at, edited_at, reply_to_message_id, rich_embeds, attachments, reactions, pinned_at, thread }: ShownMessage) => ({
  id,
  author: webhook ? { name: webhook.name, webhook: true } : { id: user.id, name: user.username, bot: user.is_bot ? true : undefined },
  time: isoTime(created_at),
  content,
  cards: rich_embeds?.length ? embedText(rich_embeds) : undefined,
  files: listed(attachments?.map(({ original_name, mime_type, size_bytes }) => ({ name: original_name, type: mime_type ?? undefined, bytes: size_bytes }))),
  reactions: listed(reactions.map(({ emoji, count }) => ({ emoji, count }))),
  reply_to: reply_to_message_id ?? undefined,
  edited: edited_at ? true : undefined,
  pinned: pinned_at ? true : undefined,
  thread_id: thread?.id
});

const showThread = ({ id, name, creator_id, message_count, last_activity_at, archived, locked, pinned }: Thread) => ({
  id, name, creator_id, messages: message_count, last_activity: new Date(last_activity_at).toISOString(),
  archived: archived || undefined, locked: locked || undefined, pinned: pinned || undefined
});

const cursor = (createdAt: string | null, id: string | null) => createdAt && id ? `${createdAt}|${id}` : undefined;
function readCursor(value: string): { createdAt: string; id: string } {
  const [, createdAt, id] = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\|(.{1,128})$/.exec(value) ?? [];
  if (!createdAt || !id) throw new ToolProblem('"before" and "after" take what an earlier answer had in "older" or "newer"');
  return { createdAt, id };
}

/** A channel with its messages, if the bot can read them. Handlers would only answer with an empty page. */
async function readable({ userId }: Caller, channelId: string): Promise<AccessSnapshot> {
  const access = await getAccess();
  const channel = access.can(userId, channelId, 'view_channel') ? access.channel(channelId) : undefined;
  if (!channel) throw new ToolProblem('Channel not found');
  if (!hasMessages(channel.type)) throw new ToolProblem(hasThreads(channel.type) ? 'This is a forum. Its messages are in its posts, see list_threads' : 'This channel has no messages');
  if (!access.can(userId, channelId, 'read_message_history')) throw new ToolProblem('You cannot read the messages of this channel');
  return access;
}

// --- The tools ---

const id = (description: string): Property => ({ type: 'string', description, minLength: 1, maxLength: 128 });
const CHANNEL = id('Id of a channel or thread');
const MESSAGE = id('Id of a message in that channel');
const CONTENT: Property = {
  type: 'string', minLength: 1, maxLength: MAX_MESSAGE_LENGTH,
  description: 'Text in Markdown. <@id> mentions a member and <@&id> a role'
};
const TIME = (description: string): Property => ({ type: 'string', description: `${description}, in UTC like 2026-01-31T18:00:00Z`, maxLength: 24 });

type Description = { name: string; title: string; description: string; properties?: Record<string, Property>; required?: string[] };
const define = ({ properties = {}, required, ...about }: Description, annotations: object, isWrite: boolean, run: Tool['run'], botsOnly = isWrite): Tool => ({
  definition: {
    ...about,
    inputSchema: { type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false },
    annotations: { ...annotations, openWorldHint: false }
  },
  writes: isWrite, botsOnly, run
});
const reads = (about: Description, run: Tool['run'], botsOnly = false) => define(about, { readOnlyHint: true }, false, run, botsOnly);
const changes = (about: Description, run: Tool['run'], { destructive = false, idempotent = false } = {}) =>
  define(about, { readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent }, true, run);

const TOOLS: Tool[] = [
  reads({
    name: 'list_channels', title: 'List channels',
    description: 'All channels you can see, by category, with their topics and whether you can write there. Threads are not in here.'
  }, async ({ userId }) => {
    const access = await getAccess();
    const categories = new Map(access.visibleCategories(userId).map(({ id, name }) => [id, name]));
    const show = async (channel: Channel) => ({
      id: channel.id, name: channel.name, type: channel.type,
      category: categories.get(channel.category_id ?? ''), topic: channel.topic || undefined,
      can_write: hasMessages(channel.type) && userId !== GUEST_ID ? await writingProblem(userId, channel, false) === null : undefined,
      tags: listed(channel.tags?.map(({ name }) => name))
    });
    return { server: (await getServer())?.title, you: userId === GUEST_ID ? undefined : userId, channels: await Promise.all(access.visibleChannels(userId).map(show)) };
  }),

  reads({
    name: 'list_members', title: 'List members',
    description: `Members with their ids, roles and whether they are online. At most ${MAX_MEMBERS}, so search by name on large servers.`,
    properties: { name: { type: 'string', description: 'Only members whose name contains this', maxLength: 100 } }
  }, async ({ userId }, { name = '' }) => {
    const wanted = name.trim().toLowerCase();
    const server = await getServer();
    const users = (await getUsers()).filter((user) => user.role !== 'system' && user.username.toLowerCase().includes(wanted));
    const online = new Set(connectionManager.getOnlineUserIds());
    const members = await hydrateUsersWithServerRoles(server!.id, users.slice(0, MAX_MEMBERS));
    return {
      total: users.length,
      members: members.map((member) => ({
        id: member.id, name: member.username, bot: member.is_bot ? true : undefined,
        // Somebody who wants to look offline does so here too.
        status: serializeMemberForViewer(member, userId, online).effective_presence_status,
        roles: listed(member.roles.filter(({ key }) => key !== ALL_USERS_ROLE_KEY).map((role) => role.name))
      }))
    };
    // Who is a member and online is nothing for the whole internet.
  }, true),

  reads({
    name: 'read_messages', title: 'Read messages',
    description: 'Up to 25 messages of a channel or thread, oldest first: the newest ones, or those before, after or around a place.',
    properties: {
      channel_id: CHANNEL,
      before: { type: 'string', description: 'Older messages: "older" of an earlier answer', maxLength: 200 },
      after: { type: 'string', description: 'What was written since: "newer" of an earlier answer', maxLength: 200 },
      around_message_id: id('A message to show with those around it')
    },
    required: ['channel_id']
  }, async (caller, { channel_id, before, after, around_message_id }) => {
    if ([before, after, around_message_id].filter((value) => value !== undefined).length > 1) throw new ToolProblem('Use only one of "before", "after" and "around_message_id"');
    await readable(caller, channel_id);
    const from = before ?? after;
    const place = from === undefined ? null : readCursor(from);
    const page = await ask(caller, 'get_messages', {
      channel_id, around_id: around_message_id,
      ...(before !== undefined ? { before_created_at: place!.createdAt, before_id: place!.id } : {}),
      ...(after !== undefined ? { after_created_at: place!.createdAt, after_id: place!.id } : {})
    }, 'messages_list');
    return {
      messages: page.messages.map(showMessage),
      older: page.has_more === false ? undefined : cursor(page.before_created_at, page.before_id),
      // Also without newer ones, to ask again later.
      newer: cursor(page.after_created_at, page.after_id) ?? after,
      has_newer: page.has_newer ?? undefined
    };
  }),

  reads({
    name: 'search_messages', title: 'Search messages',
    description: 'Finds messages in all channels and threads you can read, newest first. Needs at least one of query, author_id, has, after and before.',
    properties: {
      query: { type: 'string', description: 'Words that have to be in the message', maxLength: 200 },
      channel_id: id('Only this channel, with its threads'),
      author_id: id('Only messages of this member'),
      has: { type: 'array', description: 'Only messages with all of these', items: { type: 'string', enum: ['file', 'image', 'link'] }, maxItems: 3 },
      after: TIME('Only messages after this time'),
      before: TIME('Only messages before this time'),
      cursor: { type: 'string', description: 'The next page: "next" of an earlier answer', maxLength: 200 }
    }
  }, async (caller, input) => {
    const { messages, next } = await ask(caller, 'search_messages', input, 'search_results');
    const access = await getAccess();
    const nameOf = (channelId: string) => findThread(channelId)?.name ?? access.channel(channelId)?.name;
    return {
      messages: messages.map((message: ShownMessage) => ({ channel_id: message.channel_id, channel: nameOf(message.channel_id), ...showMessage(message) })),
      next: next ?? undefined
    };
  }),

  reads({
    name: 'list_threads', title: 'List threads',
    description: 'Threads of a text channel or posts of a forum, those with the latest messages first.',
    properties: {
      channel_id: id('Id of a text channel or forum'),
      search: { type: 'string', description: 'Only those with this in their name', maxLength: 100 },
      archived: { type: 'boolean', description: 'Only archived ones, or only open ones. Both without it' },
      cursor: { type: 'string', description: 'The next page: "next" of an earlier answer', maxLength: 200 }
    },
    required: ['channel_id']
  }, async (caller, input) => {
    const { threads, next } = await ask(caller, 'get_threads', input, 'threads_page');
    return { threads: threads.map(showThread), next: next ?? undefined };
  }),

  changes({
    name: 'send_message', title: 'Send a message',
    description: 'Writes in a channel or thread, for everybody who can see it.',
    properties: { channel_id: CHANNEL, content: CONTENT, reply_to_message_id: id('The message this answers, in the same channel') },
    required: ['channel_id', 'content']
  }, async (caller, input) => ({ message_id: (await ask(caller, 'send_message', input, 'message_sent')).message_id })),

  changes({
    name: 'edit_message', title: 'Edit a message',
    description: 'Replaces the text of a message you wrote.',
    properties: { channel_id: CHANNEL, message_id: MESSAGE, content: CONTENT },
    required: ['channel_id', 'message_id', 'content']
  }, async (caller, input) => ({ message_id: (await ask(caller, 'edit_message', input, 'message_edit_success')).message_id }), { destructive: true, idempotent: true }),

  changes({
    name: 'delete_message', title: 'Delete a message',
    description: 'Deletes a message for good. Those of others only if your roles allow it.',
    properties: { channel_id: CHANNEL, message_id: MESSAGE },
    required: ['channel_id', 'message_id']
  }, async (caller, input) => ({ deleted: (await ask(caller, 'delete_message', input, 'message_delete_success')).message_id }), { destructive: true, idempotent: true }),

  changes({
    name: 'set_reaction', title: 'Set a reaction',
    description: 'Adds or removes your own reaction to a message.',
    properties: {
      channel_id: CHANNEL, message_id: MESSAGE,
      emoji: { type: 'string', description: 'One emoji such as 👍, or one of this server as written in messages: <:name:id>', minLength: 1, maxLength: 128 },
      active: { type: 'boolean', description: 'True to add it, false to remove it' }
    },
    required: ['channel_id', 'message_id', 'emoji', 'active']
  }, async (caller, { channel_id, message_id, emoji, active }) => {
    const wanted = emoji.trim();
    const custom = readCustomEmoji(wanted)?.id;
    const isSame = (other: string) => custom ? readCustomEmoji(other)?.id === custom : other === wanted;
    // Clients can only toggle. What the bot reacted with itself is no secret to it.
    const isActive = (await getMessageReactionSummary(message_id)).some((reaction) => isSame(reaction.emoji) && reaction.user_ids.includes(caller.userId));
    if (isActive !== active) await ask(caller, 'toggle_message_reaction', { channel_id, message_id, emoji: wanted }, 'message_reaction_toggled');
    return { active };
  }, { idempotent: true }),

  changes({
    name: 'create_thread', title: 'Start a thread',
    description: 'Starts a thread in a text channel, or a post in a forum.',
    properties: {
      channel_id: id('Id of a text channel or forum'),
      name: { type: 'string', description: 'Its title', minLength: 1, maxLength: MAX_THREAD_NAME },
      content: { ...CONTENT, description: 'The first message, in Markdown. Posts in forums need one' } as Property,
      message_id: id('A message of a text channel to start the thread from'),
      tag: { type: 'string', description: 'Name of a tag of the forum. Some forums need one', maxLength: 100 }
    },
    required: ['channel_id', 'name']
  }, async (caller, { tag, ...input }) => {
    const tags = tag === undefined ? [] : ((await getAccess()).visibleChannels(caller.userId).find((channel) => channel.id === input.channel_id)?.tags ?? [])
      .filter(({ name }) => name.toLowerCase() === tag.trim().toLowerCase());
    if (tag !== undefined && !tags.length) throw new ToolProblem('There is no such tag. See list_channels');
    const { thread } = await ask(caller, 'create_thread', { ...input, ...(tags.length ? { tag_ids: tags.map((entry) => entry.id) } : {}) }, 'thread_created');
    return { thread_id: thread.id };
  })
];

/** The same for all bots, in the same order, so that assistants can keep it. */
export const BOT_TOOLS = TOOLS.map(({ definition }) => definition);
export const GUEST_TOOLS = TOOLS.filter(({ botsOnly }) => !botsOnly).map(({ definition }) => definition);
const byName = new Map(TOOLS.map((tool) => [tool.definition.name, tool]));

const answerWith = (text: string, isError = false): ToolAnswer => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });

export async function callTool(caller: Caller, name: string, input: Record<string, unknown>): Promise<ToolAnswer> {
  const tool = byName.get(name)!;
  try {
    const problem = argumentProblem(tool.definition.inputSchema, input);
    if (problem) throw new ToolProblem(problem);
    const wait = tool.writes ? writes.claim(caller.userId) : 0;
    if (wait) throw new ToolProblem(`Too many changes at once. Wait ${Math.ceil(wait / 1000)} seconds`);
    return answerWith(JSON.stringify(await tool.run(caller, input)));
  } catch (error) {
    if (error instanceof ToolProblem) return answerWith(error.message, true);
    console.error(`The MCP tool ${name} failed:`, error);
    return answerWith('Internal server error', true);
  }
}
