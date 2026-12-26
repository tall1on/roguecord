export type PollAnswer = { id: number; text: string; emoji: string | null }
/** When members see how the others voted: at any time, after voting, or after the end. */
export type PollResults = 'always' | 'voted' | 'end'

/** A poll as everybody in the channel gets it. */
export type Poll = {
  question: string
  answers: PollAnswer[]
  multiple: boolean
  anonymous: boolean
  results: PollResults
  ends_at: number | null
  ended_at: number | null
  /** How many members voted. */
  voters: number
  /** Votes per answer, in their order. Null while not everybody may know them. */
  counts: number[] | null
}

/** What the server only tells this member. */
export type OwnVote = { answers: number[]; voters: number; counts: number[] | null }

export const MAX_QUESTION = 300
export const MAX_ANSWER = 55
export const MIN_ANSWERS = 2
export const MAX_ANSWERS = 10

const HOUR = 3600, DAY = 24 * HOUR
/** In seconds. Null is without an end. */
export const POLL_LENGTHS: [string, number | null][] = [
  ['1 hour', HOUR], ['4 hours', 4 * HOUR], ['8 hours', 8 * HOUR], ['1 day', DAY], ['3 days', 3 * DAY], ['1 week', 7 * DAY], ['2 weeks', 14 * DAY], ['No end', null]
]
export const RESULT_LABELS: Record<PollResults, string> = { always: 'At any time', voted: 'After voting', end: 'After the end' }

export type PollRow = PollAnswer & {
  own: boolean
  /** Null while the results are hidden. */
  votes: number | null
  percent: number
  /** One of those with the most votes, once the poll is over. */
  won: boolean
}

/** The answers with their results, as far as this member may see them. */
export const readPollRows = (poll: Poll, own: OwnVote | undefined): PollRow[] => {
  const counts = poll.counts ?? own?.counts ?? null
  const most = counts ? Math.max(...counts) : 0
  const voters = Math.max(poll.voters, own?.voters ?? 0)
  return poll.answers.map((answer, index) => {
    const votes = counts?.[index] ?? null
    return {
      ...answer,
      own: own?.answers.includes(answer.id) ?? false,
      votes,
      percent: votes && voters ? Math.min(100, Math.round(votes / voters * 100)) : 0,
      won: poll.ended_at !== null && most > 0 && votes === most
    }
  })
}

/** Why this cannot be sent, or null. The server checks it again. */
export const getPollProblem = (question: string, answers: readonly { text: string }[]): string | null => {
  if (!question.trim()) return 'Write a question'
  const texts = answers.map(({ text }) => text.replace(/\s+/g, ' ').trim().toLowerCase())
  if (texts.some((text) => !text)) return 'Fill in every answer, or remove it'
  return new Set(texts).size < texts.length ? 'Every answer has to be different' : null
}
