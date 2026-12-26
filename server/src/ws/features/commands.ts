import crypto from 'node:crypto';
import type { HandlerMap } from '../registry';
import { type AccessSnapshot, getAccess } from '../../access';
import { filterMessage } from '../../messages/filters';
import { announceMentions } from '../../messages/mentions';
import { embedText, FormProblem, isObject, readEmbeds, type RichEmbed, toClientEmbeds } from '../../messages/richEmbeds';
import {
  type BotCommand, type BotCommandOption, type BotCommandOptionType, createMessageWithOrigin, getBotCommand, getBotCommands, getUserById, setBotCommands
} from '../../models';
import { createRateLimit } from '../../rateLimit';
import { type ClientConnection, connectionManager } from '../connectionManager';
import { postingProblem, writingProblem } from '../shared/channelAccess';
import { getResolvedUser } from '../shared/members';
import { isId, messageTextProblem, requireMessageChannel } from '../shared/messageTargets';
import { isBuiltInUser, requestIdOf } from '../shared/moderation';
import { publishMessage } from '../shared/publish';
import { reply, replyError } from '../shared/reply';
import { claimSlowmode } from '../shared/slowmode';

const MAX_COMMANDS = 50;
const MAX_OPTIONS = 10;
const MAX_TEXT_VALUE = 2000;
/** Bots that need longer answer first, and edit that answer or send another message later. */
export const ANSWER_TIME_MS = 15_000;
const MAX_OPEN_PER_MEMBER = 5;

const OPTION_TYPES: BotCommandOptionType[] = ['string', 'integer', 'number', 'boolean', 'user', 'channel', 'role'];
const NAME = /^[\p{Ll}\p{Lo}\p{N}_-]{1,32}$/u;

// --- What commands there are ---

const readDescription = (value: unknown, path: string): string => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text || text.length > 100) throw new FormProblem(path, 'Must have 1 to 100 characters.');
  return text;
};
const readName = (value: unknown, path: string, taken: Set<string>): string => {
  if (typeof value !== 'string' || !NAME.test(value)) throw new FormProblem(path, 'Must have 1 to 32 lower case letters, digits, - or _.');
  if (taken.has(value)) throw new FormProblem(path, 'Is there twice.');
  taken.add(value);
  return value;
};
const readEntries = (value: unknown, path: string, max: number): Record<string, unknown>[] => {
  if (!Array.isArray(value) || value.length > max || !value.every(isObject)) throw new FormProblem(path, `Must be a list of up to ${max} objects.`);
  return value;
};

function readCommands(value: unknown): BotCommand[] {
  const names = new Set<string>();
  return readEntries(value, 'commands', MAX_COMMANDS).map((entry, index) => {
    const path = `commands.${index}`;
    const optionNames = new Set<string>();
    const options = readEntries(entry.options ?? [], `${path}.options`, MAX_OPTIONS).map((option, at): BotCommandOption => {
      const type = option.type ?? 'string';
      if (!OPTION_TYPES.includes(type as BotCommandOptionType)) throw new FormProblem(`${path}.options.${at}.type`, `Must be one of ${OPTION_TYPES.join(', ')}.`);
      return {
        name: readName(option.name, `${path}.options.${at}.name`, optionNames),
        description: readDescription(option.description, `${path}.options.${at}.description`),
        type: type as BotCommandOptionType,
        required: option.required === true
      };
    });
    return { name: readName(entry.name, `${path}.name`, names), description: readDescription(entry.description, `${path}.description`), options };
  });
}

/** Tells a bot what is wrong with what it sent. */
const explain = (client: ClientConnection, error: unknown) => {
  if (!(error instanceof FormProblem)) throw error;
  replyError(client, error.message);
};

const handleSetCommands = async (client: ClientConnection, payload: { commands?: unknown }) => {
  if (!client.userId || !client.isBot) return replyError(client, 'Only bots have commands');
  let commands: BotCommand[];
  try { commands = readCommands(payload?.commands); } catch (error) { return explain(client, error); }
  await setBotCommands(client.userId, commands);
  reply(client, 'commands_set', { count: commands.length });
};

const handleGetCommands = async (client: ClientConnection, payload: { channel_id?: unknown }) => {
  const found = await requireMessageChannel(client, payload?.channel_id);
  if (!found) return;
  const { access, channel } = found;
  reply(client, 'commands_list', {
    channel_id: channel.id,
    commands: (await getBotCommands()).filter(({ bot_id }) => access.can(bot_id, channel.id, 'view_channel'))
      .map((command) => ({ ...command, online: connectionManager.isUserConnected(command.bot_id) }))
  });
};

// --- Using one ---

type OpenCommand = { id: string; name: string; botId: string; botName: string; channelId: string; userId: string; client: ClientConnection; timer: NodeJS.Timeout };
const open = new Map<string, OpenCommand>();
const uses = createRateLimit({ max: 5, windowMs: 5000 });

const isOpen = ({ client, userId }: OpenCommand) => client.ws.readyState === 1 && client.userId === userId;
const take = (id: string) => {
  const command = open.get(id);
  if (command) clearTimeout(command.timer);
  open.delete(id);
  return command;
};
const fail = (command: OpenCommand, message: string) => { if (isOpen(command)) reply(command.client, 'command_failed', { id: command.id, message }); };

/** Ends a command whose bot did not answer in time. */
export const expireCommand = (id: string) => {
  const command = take(id);
  if (command) fail(command, `${command.botName} did not answer /${command.name}. It may be busy or broken.`);
};

type Value = string | number | boolean;

/** Checks one option, with what the member may name. Throws what to tell them. */
async function readValue({ name, type, required }: BotCommandOption, value: unknown, access: AccessSnapshot, userId: string, botId: string): Promise<Value | undefined> {
  if (value === undefined || value === null || value === '') {
    if (required) throw new FormProblem(name, 'Is needed.');
    return undefined;
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
  } else if (type === 'integer' || type === 'number') {
    if (typeof value === 'number' && Number.isFinite(value) && (type === 'number' || Number.isSafeInteger(value))) return value;
  } else if (typeof value === 'string') {
    if (type === 'string' && value.length <= MAX_TEXT_VALUE) return value;
    if (type === 'role' && access.roles.some(({ id }) => id === value)) return value;
    if (type === 'channel' && access.can(userId, value, 'view_channel')) {
      if (access.can(botId, value, 'view_channel')) return value;
      throw new FormProblem(name, 'The bot cannot see this channel.');
    }
    if (type === 'user' && isId(value)) {
      const user = await getUserById(value);
      if (user && !isBuiltInUser(user)) return value;
    }
  }
  throw new FormProblem(name, 'Is not valid.');
}

const handleUseCommand = async (
  client: ClientConnection, payload: { channel_id?: unknown; bot_id?: unknown; name?: unknown; options?: unknown; request_id?: unknown }
) => {
  const { userId } = client;
  const found = await requireMessageChannel(client, payload?.channel_id);
  if (!found || !userId) return;
  const { access, channel } = found;
  const problem = await postingProblem(userId, channel, false);
  if (problem) return replyError(client, problem);
  if (uses.claim(userId) || [...open.values()].filter((command) => command.userId === userId).length >= MAX_OPEN_PER_MEMBER) {
    return replyError(client, 'You are using commands too fast. Wait a moment.');
  }
  const { bot_id: botId, name } = payload;
  const command = isId(botId) && typeof name === 'string' && access.can(botId, channel.id, 'view_channel') ? await getBotCommand(botId, name) : undefined;
  const bot = command && await getUserById(botId as string);
  if (!command || !bot) return replyError(client, 'This command does not exist here');
  if (!connectionManager.isUserConnected(bot.id)) return replyError(client, `${bot.username} is offline, so it cannot answer`);

  const given = isObject(payload.options) ? payload.options : {};
  const options: Record<string, Value> = {};
  try {
    for (const option of command.options) {
      const value = await readValue(option, Object.hasOwn(given, option.name) ? given[option.name] : undefined, access, userId, bot.id);
      if (value !== undefined) options[option.name] = value;
    }
  } catch (error) { return explain(client, error); }
  const tooSoon = await claimSlowmode(userId, channel.id);
  if (tooSoon) return replyError(client, tooSoon);

  const id = crypto.randomUUID();
  const timer = setTimeout(() => expireCommand(id), ANSWER_TIME_MS);
  timer.unref();
  open.set(id, { id, name: command.name, botId: bot.id, botName: bot.username, channelId: channel.id, userId, client, timer });
  reply(client, 'command_sent', { request_id: requestIdOf(payload), id, bot_id: bot.id, name: command.name, channel_id: channel.id });
  connectionManager.sendToUser(bot.id, {
    type: 'command_used',
    payload: {
      id, name: command.name, options, channel_id: channel.id, answer_within_ms: ANSWER_TIME_MS,
      user: { id: userId, username: (await getUserById(userId))?.username ?? '', role_ids: access.rolesOf(userId).map((role) => role.id) }
    }
  });
};

/** An answer only one member sees looks like a message, but is stored nowhere. */
const privateMessage = async ({ id, name, botId, channelId, userId }: OpenCommand, content: string, embeds: RichEmbed[]) => ({
  id, channel_id: channelId, user_id: botId, content,
  created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  user: await getResolvedUser(botId),
  reactions: [], attachments: [], embeds: [], mentions: { users: [], roles: [], everyone: false },
  command: { name, user_id: userId },
  ...(embeds.length ? { rich_embeds: toClientEmbeds(embeds) } : {})
});

const handleAnswerCommand = async (client: ClientConnection, payload: { id?: unknown; content?: unknown; embeds?: unknown; private?: unknown }) => {
  if (!client.userId || !client.isBot) return replyError(client, 'Only bots answer commands');
  const pending = isId(payload?.id) ? open.get(payload.id) : undefined;
  if (pending?.botId !== client.userId) return replyError(client, 'This command was answered already, or it took too long');
  const content = payload.content === undefined ? '' : payload.content;
  let embeds: RichEmbed[];
  try { embeds = readEmbeds(payload.embeds); } catch (error) { return explain(client, error); }
  const problem = messageTextProblem(content, embeds.length > 0);
  if (problem) return replyError(client, problem);

  // From here on a second answer is refused.
  const command = take(pending.id);
  if (!command) return;
  const text = (content as string).trim();
  const searchText = embedText(embeds);
  const access = await getAccess();
  const channel = access.channel(command.channelId);
  const isPrivate = payload.private === true;
  const refusal = !channel || !access.can(command.botId, command.channelId, 'view_channel') ? 'Channel not found'
    : (isPrivate ? null : await writingProblem(command.botId, channel, false))
      ?? await filterMessage({ userId: command.botId, channelId: command.channelId, content: [text, searchText].filter(Boolean).join('\n'), fileNames: [], isEdit: false });
  if (refusal) {
    fail(command, `${command.botName} could not answer /${command.name} here.`);
    return replyError(client, refusal);
  }

  if (isPrivate) {
    const message = await privateMessage(command, text, embeds);
    const maySee = (await getAccess()).can(command.userId, command.channelId, 'view_channel');
    if (isOpen(command) && maySee) reply(command.client, 'command_answer', { id: command.id, private: true, message });
    return reply(client, 'command_answered', { id: command.id, message_id: null });
  }
  const message = await createMessageWithOrigin({
    channelId: command.channelId, userId: command.botId, content: text, embeds, searchText,
    origin: { command: command.name, command_user_id: command.userId }
  });
  await announceMentions(message);
  await publishMessage(message);
  if (isOpen(command)) reply(command.client, 'command_answer', { id: command.id, private: false, message_id: message.id });
  reply(client, 'command_answered', { id: command.id, message_id: message.id });
};

/** Message types this module answers. */
export const commandHandlers: HandlerMap = {
  set_commands: handleSetCommands,
  get_commands: handleGetCommands,
  use_command: handleUseCommand,
  answer_command: handleAnswerCommand
};
