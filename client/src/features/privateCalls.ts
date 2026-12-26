import { defineAsyncComponent, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { openDialog } from '../ui/dialogs'
import { isPrivateCallShown } from '../utils/privateCallState'

const PrivateCallWindow = defineAsyncComponent(() => import('../components/inbox/PrivateCallWindow.vue'))
// Most of the time there is no call, so this is only loaded for one.
const loadCalls = () => import('../stores/privateCall').then(({ usePrivateCallStore }) => usePrivateCallStore())

export const startPrivateCalls = () => {
  useChatStore().inbox.onCall((message) => { void loadCalls().then((calls) => calls.handle(message)) })
  let close: (() => void) | undefined
  watch(isPrivateCallShown, (isShown) => {
    close?.()
    close = isShown ? openDialog(PrivateCallWindow) : undefined
  })
}

export const startPrivateCall = async (person: string, video = false) => (await loadCalls()).start(person, video)
