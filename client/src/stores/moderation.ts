import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { User } from './chat'

export type MemberTimeout = { user_id: string; until: number; reason: string | null; moderator_user_id: string }

/** What moderators see of others. The own timeout belongs to the rights of the member, see `ownTimeout` in the chat store. */
export const useModerationStore = defineStore('moderation', () => {
  /** Older servers know no timeouts, nicknames, complaints and lists of bans. */
  const supported = ref(false)
  const timeouts = shallowRef(new Map<string, MemberTimeout>())
  /** Null for members who cannot do anything about complaints. */
  const openComplaints = ref<number | null>(null)
  const canHandleComplaints = computed(() => openComplaints.value !== null)

  const apply = (payload: any) => {
    supported.value = true
    timeouts.value = new Map((Array.isArray(payload.timeouts) ? payload.timeouts as MemberTimeout[] : []).map((entry) => [entry.user_id, entry]))
    openComplaints.value = typeof payload.open_complaints === 'number' ? payload.open_complaints : null
  }

  const reset = () => {
    supported.value = false
    timeouts.value = new Map()
    openComplaints.value = null
  }

  return { supported, timeouts, openComplaints, canHandleComplaints, apply, reset }
})

/** The accounts of the server itself, which nobody can moderate. */
export const isBuiltInUser = (user: Pick<User, 'role' | 'is_webhook'>) => user.role === 'system' || user.role === 'bot' || user.is_webhook === true
