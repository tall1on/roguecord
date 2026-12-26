import { defineAsyncComponent, shallowReactive } from 'vue'
import { openDialog } from './dialogs'

type NoticeAction = { label: string; run: () => unknown }
export type Notice = { id: number; text: string; action?: NoticeAction }

export const notices = shallowReactive<Notice[]>([])
const AppNotices = defineAsyncComponent(() => import('../components/ui/AppNotices.vue'))
const SHOWN_MS = 7000
/** Longer, so that there is time to decide. */
const SHOWN_WITH_ACTION_MS = 30_000
let nextId = 1
let isShown = false

export const closeNotice = (id: number) => {
  const index = notices.findIndex((notice) => notice.id === id)
  if (index >= 0) notices.splice(index, 1)
}

/** Shows a short text for a few seconds, without interrupting anything. It can have one button. */
export const notify = (text: string, action?: NoticeAction) => {
  if (!isShown) openDialog(AppNotices)
  isShown = true
  // The same thing twice only stays longer.
  const same = notices.find((notice) => notice.text === text)
  if (same) closeNotice(same.id)
  const id = nextId++
  notices.push({ id, text, action })
  if (notices.length > 3) notices.shift()
  // Nothing outside an open dialog can be clicked, so a button waits until it is closed.
  const expire = () => { if (action && document.querySelector('dialog:modal')) setTimeout(expire, SHOWN_MS); else closeNotice(id) }
  setTimeout(expire, action ? SHOWN_WITH_ACTION_MS : SHOWN_MS)
}
