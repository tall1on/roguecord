import { defineStore } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import { useChatStore, type Channel } from './chat'
import { onServerEvent, onServerReset } from './serverEvents'

/** How long the signed-in member still has to wait in channels with slowmode. The server decides, this only shows it. */
export const useSlowmodeStore = defineStore('slowmode', () => {
  const chat = useChatStore()
  const readyAt = reactive(new Map<string, number>())
  const now = ref(Date.now())
  const isWaiting = computed(() => [...readyAt.values()].some((time) => time > now.value))

  watch(isWaiting, (waiting, _, onCleanup) => {
    if (!waiting) return
    const timer = window.setInterval(() => { now.value = Date.now() }, 250)
    onCleanup(() => window.clearInterval(timer))
  })

  onServerEvent('slowmode_state', ({ channel_id, remaining_ms }) => {
    if (typeof channel_id !== 'string') return
    now.value = Date.now()
    if (remaining_ms > 0) readyAt.set(channel_id, now.value + remaining_ms)
    else readyAt.delete(channel_id)
  })
  onServerReset(() => readyAt.clear())

  const applies = (channel: Channel) => !!channel.slowmode_seconds && !chat.canInChannel(channel.id, 'bypass_slowmode')
  /** Whole seconds until the member may write again. */
  const remaining = (channel: Channel) => applies(channel) ? Math.max(0, Math.ceil(((readyAt.get(channel.id) ?? 0) - now.value) / 1000)) : 0
  const request = (channelId: string) => { chat.send('get_slowmode', { channel_id: channelId }) }

  return { applies, remaining, request }
})
