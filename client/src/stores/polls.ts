import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'
import type { OwnVote } from '../utils/polls'
import { useChatStore, type Message } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'

const MAX_ASKED = 100

/** What this member voted. The polls themselves are part of their messages, which are the same for everybody. */
export const usePollsStore = defineStore('polls', () => {
  const chat = useChatStore()
  const own = reactive(new Map<string, OwnVote>())
  /** Goes up when votes could have been missed, so that polls on the screen ask again. */
  const connection = ref(0)

  onServerEvent('poll_votes', ({ polls }) => {
    for (const { message_id, answers, voters, counts } of polls) own.set(message_id, { answers, voters, counts })
  })
  // For those who voted, when the others do not see the results yet.
  onServerEvent('poll_counts', ({ message_id, voters, counts }) => {
    const vote = own.get(message_id)
    if (vote?.answers.length) own.set(message_id, { ...vote, voters, counts })
  })
  onServerEvent('channels_list', () => { connection.value++ })
  onServerReset(() => own.clear())

  const wanted = new Map<string, Set<string>>()
  let asking = false
  /** Asks what the member voted, for all polls that appear at the same time together. */
  const load = ({ channel_id, id }: Message) => {
    if (!wanted.has(channel_id)) wanted.set(channel_id, new Set())
    wanted.get(channel_id)!.add(id)
    if (asking) return
    asking = true
    setTimeout(() => {
      asking = false
      for (const [channel_id, ids] of wanted) {
        const all = [...ids]
        for (let index = 0; index < all.length; index += MAX_ASKED) chat.send('get_poll_votes', { channel_id, message_ids: all.slice(index, index + MAX_ASKED) })
      }
      wanted.clear()
    }, 0)
  }

  /** Replaces the own vote. Without answers it is taken back. */
  const vote = (message: Message, answers: number[]) =>
    chat.request('poll_vote', { channel_id: message.channel_id, message_id: message.id, answers }, ({ type, payload }) =>
      type === 'poll_votes' && payload.polls.some((poll: { message_id: string }) => poll.message_id === message.id) ? true : null)

  const end = (message: Message) => chat.request('end_poll', { channel_id: message.channel_id, message_id: message.id }, ({ type, payload }) =>
    type === 'poll_ended' && payload.message_id === message.id ? true : null)

  return { own, connection, load, vote, end }
})
