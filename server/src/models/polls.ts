import { prisma } from '../db';
import { sqlStore, type SqlStore } from '../sql';
import { addMessageExtra } from './messages';
import { dbAll, dbGet, dbRun } from './store';
import { shownName } from './users';

export const POLL_RESULTS = ['always', 'voted', 'end'] as const;
/** When members see how the others voted: at any time, after voting, or after the end. */
export type PollResults = typeof POLL_RESULTS[number];
export type PollAnswer = { id: number; text: string; emoji: string | null };

/** A poll as everybody in the channel gets it. */
export type Poll = {
  question: string;
  answers: PollAnswer[];
  multiple: boolean;
  anonymous: boolean;
  results: PollResults;
  ends_at: number | null;
  ended_at: number | null;
  /** How many members voted. */
  voters: number;
  /** Votes per answer, in their order. Null while not everybody may know them. */
  counts: number[] | null;
};
export type StoredPoll = Omit<Poll, 'counts'> & { message_id: string; channel_id: string; author_id: string; counts: number[] };
export type NewPoll = Pick<Poll, 'question' | 'answers' | 'multiple' | 'anonymous' | 'results' | 'ends_at'>;

type PollRow = {
  message_id: string; channel_id: string; author_id: string; question: string; answers: string; multiple: number; anonymous: number;
  results: PollResults; ends_at: number | null; ended_at: number | null;
};

const getPolls = async (messageIds: string[]): Promise<StoredPoll[]> => {
  const ids = JSON.stringify(messageIds);
  const rows = await dbAll<PollRow>(`SELECT p.*, m.channel_id, m.user_id AS author_id FROM polls p JOIN messages m ON m.id = p.message_id
    WHERE p.message_id IN (SELECT value FROM json_each(?))`, [ids]);
  if (!rows.length) return [];
  const votes = await dbAll<{ message_id: string; answer: number; votes: number }>(
    'SELECT message_id, answer, COUNT(*) AS votes FROM poll_votes WHERE message_id IN (SELECT value FROM json_each(?)) GROUP BY message_id, answer', [ids]);
  const voters = new Map((await dbAll<{ message_id: string; voters: number }>(
    'SELECT message_id, COUNT(DISTINCT user_id) AS voters FROM poll_votes WHERE message_id IN (SELECT value FROM json_each(?)) GROUP BY message_id', [ids]))
    .map((row) => [row.message_id, row.voters]));
  return rows.map(({ message_id, channel_id, author_id, question, answers: json, multiple, anonymous, results, ends_at, ended_at }) => {
    const answers = JSON.parse(json) as PollAnswer[];
    return {
      message_id, channel_id, author_id, question, answers, multiple: !!multiple, anonymous: !!anonymous, results, ends_at, ended_at,
      voters: voters.get(message_id) ?? 0,
      counts: answers.map(({ id }) => votes.find((vote) => vote.message_id === message_id && vote.answer === id)?.votes ?? 0)
    };
  });
};

export const getPoll = async (messageId: string): Promise<StoredPoll | undefined> => (await getPolls([messageId]))[0];

/** Whether somebody may see how the others voted. */
export const showsPollResults = ({ results, ended_at }: Pick<Poll, 'results' | 'ended_at'>, hasVoted: boolean): boolean =>
  ended_at !== null || results === 'always' || (results === 'voted' && hasVoted);

export const toPublicPoll = ({ message_id: _message, channel_id: _channel, author_id: _author, counts, ...poll }: StoredPoll): Poll =>
  ({ ...poll, counts: showsPollResults(poll, false) ? counts : null });

addMessageExtra('poll', async (messages) =>
  new Map((await getPolls(messages.map(({ id }) => id))).map((poll) => [poll.message_id, toPublicPoll(poll)])));

export const createPoll = (messageId: string, { question, answers, multiple, anonymous, results, ends_at }: NewPoll): Promise<void> =>
  dbRun('INSERT INTO polls (message_id, question, answers, multiple, anonymous, results, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [messageId, question, JSON.stringify(answers), Number(multiple), Number(anonymous), results, ends_at]);

export const deletePoll = (messageId: string): Promise<void> => dbRun('DELETE FROM polls WHERE message_id = ?', [messageId]);

export const countOpenPolls = async (userId: string): Promise<number> => (await dbGet<{ polls: number }>(
  'SELECT COUNT(*) AS polls FROM polls p JOIN messages m ON m.id = p.message_id WHERE p.ended_at IS NULL AND m.user_id = ?', [userId]))!.polls;

const readOwnVotes = async (store: Pick<SqlStore, 'all'>, messageId: string, userId: string): Promise<number[]> =>
  (await store.all<{ answer: number }>('SELECT answer FROM poll_votes WHERE message_id = ? AND user_id = ? ORDER BY answer', [messageId, userId]))
    .map(({ answer }) => answer);

/** Replaces the votes of a member. Returns whether something changed, or null if the poll is over or gone. */
export const setPollVotes = (messageId: string, userId: string, answers: number[]): Promise<boolean | null> => prisma.$transaction(async (tx) => {
  const store = sqlStore(tx);
  const open = await store.get('SELECT 1 FROM polls WHERE message_id = ? AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > ?)', [messageId, Date.now()]);
  if (!open) return null;
  const before = await readOwnVotes(store, messageId, userId);
  if (before.length === answers.length && before.every((answer) => answers.includes(answer))) return false;
  const chosen = JSON.stringify(answers);
  await store.run('DELETE FROM poll_votes WHERE message_id = ? AND user_id = ? AND answer NOT IN (SELECT value FROM json_each(?))', [messageId, userId, chosen]);
  await store.run('INSERT OR IGNORE INTO poll_votes (message_id, user_id, answer) SELECT ?, ?, value FROM json_each(?)', [messageId, userId, chosen]);
  return true;
});

/** What a member chose in these polls of a channel. Nobody else gets it from here. */
export const getOwnPollVotes = async (channelId: string, messageIds: string[], userId: string): Promise<{ poll: StoredPoll; answers: number[] }[]> => {
  const polls = (await getPolls(messageIds)).filter((poll) => poll.channel_id === channelId);
  const votes = await dbAll<{ message_id: string; answer: number }>(
    'SELECT message_id, answer FROM poll_votes WHERE user_id = ? AND message_id IN (SELECT value FROM json_each(?)) ORDER BY answer',
    [userId, JSON.stringify(polls.map(({ message_id }) => message_id))]);
  return polls.map((poll) => ({ poll, answers: votes.filter(({ message_id }) => message_id === poll.message_id).map(({ answer }) => answer) }));
};

export const getPollVoterIds = async (messageId: string): Promise<Set<string>> =>
  new Set((await dbAll<{ user_id: string }>('SELECT DISTINCT user_id FROM poll_votes WHERE message_id = ?', [messageId])).map(({ user_id }) => user_id));

/** Who voted for an answer, in the order they did. Only for polls that are not anonymous. */
export const getPollVoters = (messageId: string, answer: number, after: number, limit: number) =>
  dbAll<{ id: number; user_id: string; username: string }>(`SELECT v.rowid AS id, v.user_id, ${shownName('u')} AS username
    FROM poll_votes v JOIN users u ON u.id = v.user_id JOIN polls p ON p.message_id = v.message_id AND p.anonymous = 0
    WHERE v.message_id = ? AND v.answer = ? AND v.rowid > ? ORDER BY v.rowid LIMIT ?`, [messageId, answer, after, limit]);

/** Ends a poll. False if it was over already. */
export const endPoll = async (messageId: string): Promise<boolean> => {
  const { count } = await prisma.polls.updateMany({ where: { message_id: messageId, ended_at: null }, data: { ended_at: Date.now() } });
  return count > 0;
};

export const getNextPollEnd = async (): Promise<number | null> =>
  (await dbGet<{ at: number | null }>('SELECT MIN(ends_at) AS at FROM polls WHERE ended_at IS NULL'))!.at;

export const getDuePollIds = async (): Promise<string[]> =>
  (await dbAll<{ message_id: string }>('SELECT message_id FROM polls WHERE ended_at IS NULL AND ends_at <= ? ORDER BY ends_at', [Date.now()]))
    .map(({ message_id }) => message_id);

/** Polls that ended without anybody being told, because the server stopped in between. */
export const getUnannouncedPollIds = async (): Promise<string[]> =>
  (await dbAll<{ message_id: string }>('SELECT message_id FROM polls WHERE ended_at IS NOT NULL AND result_message_id IS NULL')).map(({ message_id }) => message_id);

export const setPollResultMessage = (messageId: string, resultMessageId: string): Promise<void> =>
  dbRun('UPDATE polls SET result_message_id = ? WHERE message_id = ?', [resultMessageId, messageId]);

export const findReplyOf = async (messageId: string, userId: string): Promise<string | null> =>
  (await dbGet<{ id: string }>('SELECT id FROM messages WHERE reply_to_message_id = ? AND user_id = ? LIMIT 1', [messageId, userId]))?.id ?? null;

/** A poll is stored right before its message, so the server can stop in between. */
export const deletePollsWithoutMessage = (): Promise<void> =>
  dbRun('DELETE FROM polls WHERE message_id NOT IN (SELECT id FROM messages)');
