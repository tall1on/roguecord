import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { CommunityState } from '../utils/communitySettings'

const nothing = (): CommunityState => ({ rules: null, questions: null, welcome: null })

/** What the server wants from new members, and what every member can choose for themselves. */
export const useCommunityStore = defineStore('community', () => {
  /** Older servers have no AutoMod, no rules to accept, and no questions. */
  const supported = ref(false)
  const state = ref(nothing())
  /** The member closed the window. It comes back with the button above the channel. */
  const isPostponed = ref(false)
  const now = ref(Date.now())

  const nextStep = computed(() => state.value.rules ? 'rules' : state.value.questions?.pending ? 'questions' : state.value.welcome ? 'welcome' : null)
  /** For those who manage AutoMod. */
  const pausedUntil = computed(() => {
    const until = state.value.joining_paused_until
    return until && until > now.value ? until : null
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const watchPause = () => {
    clearTimeout(timer)
    now.value = Date.now()
    // Longer timers would run at once.
    if (pausedUntil.value) timer = setTimeout(watchPause, Math.min(pausedUntil.value - now.value + 500, 2 ** 31 - 1))
  }

  const apply = (payload: CommunityState) => {
    // Rules that changed or are asked for again are news, also for somebody who closed the window.
    if (payload.rules && payload.rules.version !== state.value.rules?.version) isPostponed.value = false
    supported.value = true
    state.value = payload
    watchPause()
  }

  const reset = () => {
    supported.value = false
    state.value = nothing()
    isPostponed.value = false
    watchPause()
  }

  return { supported, state, isPostponed, nextStep, pausedUntil, apply, reset }
})
