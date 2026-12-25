import { defineAsyncComponent, shallowReactive } from 'vue'
import { openDialog } from './dialogs'

export type Notice = { id: number; text: string }

export const notices = shallowReactive<Notice[]>([])
const AppNotices = defineAsyncComponent(() => import('../components/ui/AppNotices.vue'))
const SHOWN_MS = 7000
let nextId = 1
let isShown = false

export const closeNotice = (id: number) => {
  const index = notices.findIndex((notice) => notice.id === id)
  if (index >= 0) notices.splice(index, 1)
}

/** Shows a short text for a few seconds, without interrupting anything. */
export const notify = (text: string) => {
  if (!isShown) openDialog(AppNotices)
  isShown = true
  // The same thing twice only stays longer.
  const same = notices.find((notice) => notice.text === text)
  if (same) closeNotice(same.id)
  const id = nextId++
  notices.push({ id, text })
  if (notices.length > 3) notices.shift()
  setTimeout(() => closeNotice(id), SHOWN_MS)
}
