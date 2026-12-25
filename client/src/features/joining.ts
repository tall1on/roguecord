import { defineAsyncComponent, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { openDialog } from '../ui/dialogs'

const JoinServerDialog = defineAsyncComponent(() => import('../components/dialogs/JoinServerDialog.vue'))

/** Asks for an invite or password while a server wants one. */
export const startJoining = () => {
  const chat = useChatStore()
  let close: (() => void) | null = null
  watch(() => chat.joinRequest !== null, (needed) => {
    close?.()
    close = needed ? openDialog(JoinServerDialog) : null
  })
}
