import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'

const INTERVAL_MS = 10_000
const now = ref(Date.now())
let users = 0
let timer = 0
const tick = () => { now.value = Date.now() }

/** The time, for texts such as "in 5 minutes". One timer is enough for the whole app, and only while somebody needs it. */
export const useNow = (needed: () => boolean = () => true): Readonly<Ref<number>> => {
  let active = false
  const set = (wanted: boolean) => {
    if (wanted === active) return
    active = wanted
    users += wanted ? 1 : -1
    window.clearInterval(timer)
    if (!users) return
    tick()
    timer = window.setInterval(tick, INTERVAL_MS)
  }
  watch(needed, set, { immediate: true })
  onScopeDispose(() => set(false))
  return readonly(now)
}
