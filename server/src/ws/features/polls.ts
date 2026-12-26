import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { getAccess } from '../../access';
import { createAttemptLimit } from '../../attemptLimit';
import { recordAudit } from '../../audit';
import { canHavePolls } from '../../channelRules';
import { isUnicodeEmoji } from '../../emojiText';
import { filterMessage } from '../../messages/filters';
import { escapeMessageText } from '../../messageText';
import {
  countOpenPolls, createMessage, createPoll, deletePoll, deletePollsWithoutMessage, endPoll, findReplyOf, getDuePollIds, getMessageById, getNextPollEnd,
  getOrCreateSystemUser, getOwnPollVotes, getPoll, getPollVoterIds, getPollVoters, getUnannouncedPollIds, getUserById, markChannelReadUpToMessage,
  type NewPoll, POLL_RESULTS, type PollAnswer, setPollResultMessage, setPollVotes, showsPollResults, type StoredPoll, toPublicPoll
} from '../../models';
import { createSchedule } from '../../schedule';
import { connectionManager, type ClientConnection } from '../connectionManager';
import type { HandlerMap } from '../registry';
import { broadcastToChannel, postingProblem, requireChannelPermission, sendError } from '../shared/channelAccess';
import { createCombiner } from '../shared/combine';
import { isId, moderatableAuthors, requireMessage, requireMessageChannel } from '../shared/messageTargets';
import { readCursor, readDuration, requestIdOf, sendTo } from '../shared/moderation';
import { publishMessage } from '../shared/publish';
import { claimSlowmode } from '../shared/slowmode';

const MAX_QUESTION = 300;
const MAX_ANSWER = 55;
const MIN_ANSWERS = 2;
const MAX_ANSWERS = 10;
const MIN_SECONDS = 60 * 60;
const MAX_SECONDS = 14 * 24 * 60 * 60;
const MAX_OPEN_PER_MEMBER = 25;
const VOTERS_PER_PAGE = 50;
const MAX_ASKED = 100;
const UPDATE_INTERVAL_MS = 1000;

const creations = createAttemptLimit({ max: 5, windowMs: 10 * 60_000 });
const votes = createAttemptLimit({ max: 40, windowMs: 60_000 });

const NOT_FOUND = 'Message channel not found';

const readLine = (value: unknown, max: number): string | null => {
  const text = typeof value === 'string' && value.length <= max * 4 ? value.replace(/\s+/g, ' ').trim() : '';
  return text && text.length <= max ? text : null;
};

/** The poll a payload describes, or what is wrong with it. */
const readPoll = (payload: any): NewPoll | string => {
  const question = readLine(payload?.question, MAX_QUESTION);
  if (!question) return `A question needs 1 to ${MAX_QUESTION} characters`;
  const given: unknown = payload.answers;
  if (!Array.isArray(given) || given.length < MIN_ANSWERS || given.length > MAX_ANSWERS) return `A poll needs ${MIN_ANSWERS} to ${MAX_ANSWERS} answers`;
  const answers: PollAnswer[] = [];
  for (const entry of given) {
    const text = readLine(entry?.text, MAX_ANSWER);
    if (!text) return `Every answer needs 1 to ${MAX_ANSWER} characters`;
    const emoji = entry.emoji ?? null;
    if (emoji !== null && (typeof emoji !== 'string' || !isUnicodeEmoji(emoji))) return 'Invalid emoji';
    if (answers.some((other) => other.text.toLowerCase() === text.toLowerCase())) return 'Every answer has to be different';
    answers.push({ id: answers.length + 1, text, emoji });
  }
  const results = payload.results ?? 'always';
  if (!POLL_RESULTS.includes(results)) return 'Invalid poll';
  const seconds = payload.duration_seconds == null ? null : readDuration(payload.duration_seconds, MIN_SECONDS, MAX_SECONDS);
  if (seconds === null && payload.duration_seconds != null) return 'A poll can be open for one hour to two weeks';
  return {
    question, answers, multiple: payload.multiple === true, anonymous: payload.anonymous === true, results,
    ends_at: seconds === null ? null : Date.now() + seconds * 1000
  };
};

const describeAnswer = ({ text, emoji }: PollAnswer) => emoji ? `${emoji} ${text}` : text;

/** What the message says, for search, previews, notifications and older clients. */
const describePoll = ({ question, answers }: NewPoll, write: (text: string) => string) =>
  [`Poll: ${write(question)}`, ...answers.map((answer, index) => `${index + 1}. ${write(describeAnswer(answer))}`)].join('\n');

const handleCreatePoll = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const target = await requireMessageChannel(client, payload?.channel_id);
  if (!target) return;
  const { channel } = target;
  if (!canHavePolls(channel.type)) return sendError(client, 'Polls are not possible in this channel');
  if (!(await requireChannelPermission(client, channel.id, 'create_polls', 'You cannot create polls in this channel', NOT_FOUND))) return;
  const problem = await postingProblem(userId, channel, false);
  if (problem) return sendError(client, problem);
  const poll = readPoll(payload);
  if (typeof poll === 'string') return sendError(client, poll);
  if (await countOpenPolls(userId) >= MAX_OPEN_PER_MEMBER) return sendError(client, `You have ${MAX_OPEN_PER_MEMBER} open polls. End one of them first`);
  if (!creations.start(userId)) return sendError(client, 'You created many polls. Try again in a few minutes');
  const refusal = await filterMessage({ userId, channelId: channel.id, content: describePoll(poll, (text) => text), fileNames: [], isEdit: false })
    ?? await claimSlowmode(userId, channel.id);
  if (refusal) return sendError(client, refusal);

  const id = crypto.randomUUID();
  // First the poll, so that nobody ever gets the message without it.
  await createPoll(id, poll);
  const message = await createMessage(channel.id, userId, describePoll(poll, escapeMessageText), null, id).catch(async (error) => {
    await deletePoll(id);
    throw error;
  });
  await markChannelReadUpToMessage({ userId, channelId: channel.id, messageId: id, messageCreatedAt: message.created_at });
  await publishMessage(message);
  if (poll.ends_at !== null) void schedule.update();
  sendTo(client, 'poll_created', { request_id: requestIdOf(payload), channel_id: channel.id, message_id: id });
};

/** The poll a payload names with `channel_id` and `message_id`, if the client can see it and what was written before. */
const requirePoll = async (client: ClientConnection, payload: any) => {
  const target = await requireMessage(client, payload);
  if (!target) return null;
  const poll = await getPoll(target.message.id);
  if (!poll) sendError(client, 'Poll not found');
  else if (!target.access.can(client.userId, target.channel.id, 'read_message_history')) sendError(client, 'You need to see the history of this channel for that');
  else return { ...target, poll };
  return null;
};

const sendToVoters = async (poll: StoredPoll) => {
  const voters = await getPollVoterIds(poll.message_id);
  const access = await getAccess();
  const { channel_id, message_id, counts } = poll;
  const data = JSON.stringify({ type: 'poll_counts', payload: { channel_id, message_id, voters: poll.voters, counts } });
  for (const { ws, userId } of connectionManager.getClients()) {
    if (userId && voters.has(userId) && ws.readyState === WebSocket.OPEN && access.can(userId, channel_id, 'view_channel')) ws.send(data);
  }
};

const publishPoll = async (messageId: string) => {
  const poll = await getPoll(messageId);
  if (!poll) return;
  await broadcastToChannel(poll.channel_id, { type: 'poll_updated', payload: { channel_id: poll.channel_id, message_id: messageId, poll: toPublicPoll(poll) } });
  if (poll.results === 'voted' && poll.ended_at === null) await sendToVoters(poll);
};
const updatePoll = createCombiner('a poll', UPDATE_INTERVAL_MS, publishPoll);

/** What only this member may know about a poll. */
const ownView = (poll: StoredPoll, answers: number[]) =>
  ({ message_id: poll.message_id, answers, voters: poll.voters, counts: showsPollResults(poll, answers.length > 0) ? poll.counts : null });

const handleVote = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const target = await requirePoll(client, payload);
  if (!target) return;
  const { access, channel, poll } = target;
  const limited = access.limitProblem(userId);
  if (limited) return sendError(client, limited);
  const answers: unknown = payload.answers;
  if (!Array.isArray(answers) || answers.length > poll.answers.length || new Set(answers).size !== answers.length
    || !answers.every((answer) => poll.answers.some(({ id }) => id === answer))) return sendError(client, 'Invalid vote');
  if (answers.length > 1 && !poll.multiple) return sendError(client, 'Only one answer is possible');
  if (!votes.start(userId)) return sendError(client, 'You vote too often. Wait a moment');

  const changed = await setPollVotes(poll.message_id, userId, answers);
  if (changed === null) return sendError(client, 'This poll has ended');
  const [own] = await getOwnPollVotes(channel.id, [poll.message_id], userId);
  if (!own) return sendError(client, 'Poll not found');
  connectionManager.sendToUser(userId, { type: 'poll_votes', payload: { channel_id: channel.id, polls: [ownView(own.poll, own.answers)] } });
  if (changed) updatePoll(poll.message_id);
};

/** What a member chose, for the polls their client shows. */
const handleGetVotes = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const target = await requireMessageChannel(client, payload?.channel_id);
  if (!target) return;
  const ids: unknown = payload.message_ids;
  if (!Array.isArray(ids) || ids.length > MAX_ASKED || !ids.every(isId)) return sendError(client, 'Invalid poll');
  const own = await getOwnPollVotes(target.channel.id, ids, client.userId);
  sendTo(client, 'poll_votes', { channel_id: target.channel.id, polls: own.map(({ poll, answers }) => ownView(poll, answers)) });
};

const handleGetVoters = async (client: ClientConnection, payload: any) => {
  if (!client.userId) return;
  const target = await requirePoll(client, payload);
  if (!target) return;
  const { poll, channel } = target;
  const index = poll.answers.findIndex(({ id }) => id === payload.answer);
  if (index < 0) return sendError(client, 'Invalid poll');
  if (poll.anonymous) return sendError(client, 'This poll is anonymous');
  const [own] = await getOwnPollVotes(channel.id, [poll.message_id], client.userId);
  if (!own || !showsPollResults(poll, own.answers.length > 0)) return sendError(client, 'The results are still hidden');
  const rows = await getPollVoters(poll.message_id, payload.answer, readCursor(payload.after) ?? 0, VOTERS_PER_PAGE + 1);
  const voters = rows.slice(0, VOTERS_PER_PAGE);
  sendTo(client, 'poll_voters', {
    request_id: requestIdOf(payload), message_id: poll.message_id, answer: payload.answer, total: poll.counts[index],
    voters, next: rows.length > voters.length ? voters.at(-1)!.id : null
  });
};

const describeResult = ({ question, answers, counts, voters }: StoredPoll): string => {
  const name = `**${escapeMessageText(question)}**`;
  const most = Math.max(...counts);
  if (!most) return `The poll ${name} has ended. Nobody voted.`;
  const winners = answers.filter((_, index) => counts[index] === most).map((answer) => `**${escapeMessageText(describeAnswer(answer))}**`);
  const share = `${most} of ${voters} ${voters === 1 ? 'voter' : 'voters'} (${Math.round(most / voters * 100)}%)`;
  return winners.length === 1
    ? `The poll ${name} has ended. The winner is ${winners[0]} with ${share}.`
    : `The poll ${name} has ended in a tie between ${winners.slice(0, -1).join(', ')} and ${winners.at(-1)} with ${share} each.`;
};

/** Says in the channel how a poll ended. If that happened already, it is only noted. */
const announceResult = async (messageId: string) => {
  const poll = await getPoll(messageId);
  if (!poll) return;
  const { id: systemId } = await getOrCreateSystemUser();
  const existing = await findReplyOf(messageId, systemId);
  if (existing) return setPollResultMessage(messageId, existing);
  const message = await createMessage(poll.channel_id, systemId, describeResult(poll), messageId);
  await setPollResultMessage(messageId, message.id);
  await publishMessage(message);
};

const finishPoll = async (messageId: string): Promise<boolean> => {
  if (!await endPoll(messageId)) return false;
  await publishPoll(messageId);
  await announceResult(messageId);
  return true;
};

const handleEndPoll = async (client: ClientConnection, payload: any) => {
  const { userId } = client;
  if (!userId) return;
  const target = await requirePoll(client, payload);
  if (!target) return;
  const { access, channel, message, poll } = target;
  const isAuthor = message.user_id === userId;
  const limited = access.limitProblem(userId);
  if (limited) return sendError(client, limited);
  if (!isAuthor) {
    if (!(await requireChannelPermission(client, channel.id, 'manage_messages', 'Only its author and moderators can end a poll', NOT_FOUND))) return;
    if (!(await moderatableAuthors(access, userId, [message.user_id])).size) return sendError(client, 'You can only end polls of members below your highest role');
  }
  if (!await finishPoll(message.id)) return sendError(client, 'This poll has ended');
  sendTo(client, 'poll_ended', { channel_id: channel.id, message_id: message.id });
  if (isAuthor) return;
  await recordAudit({
    actorId: userId, action: 'poll.end', targetType: 'message', targetId: message.id, targetName: (await getUserById(message.user_id))?.username ?? null,
    details: { channel_id: channel.id, channel_name: channel.name, author_id: message.user_id, question: poll.question }
  });
};

const schedule = createSchedule('polls', {
  next: getNextPollEnd,
  run: async () => { for (const id of await getDuePollIds()) await finishPoll(id); }
});

/** Ends polls on time, also those that should have ended while the server did not run. */
export async function startPolls(): Promise<void> {
  await deletePollsWithoutMessage();
  for (const id of await getUnannouncedPollIds()) if (await getMessageById(id)) await announceResult(id);
  await schedule.runNow();
}

/** Message types this module answers. */
export const pollHandlers: HandlerMap = {
  create_poll: handleCreatePoll,
  poll_vote: handleVote,
  get_poll_votes: handleGetVotes,
  get_poll_voters: handleGetVoters,
  end_poll: handleEndPoll
};
