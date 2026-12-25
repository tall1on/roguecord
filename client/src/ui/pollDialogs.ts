import { defineAsyncComponent } from 'vue'
import type { Channel, Message } from '../stores/chat'
import { openDialog } from './dialogs'

const PollDialog = defineAsyncComponent(() => import('../components/polls/PollDialog.vue'))
const PollVotersDialog = defineAsyncComponent(() => import('../components/polls/PollVotersDialog.vue'))

export const openCreatePoll = (channel: Channel) => openDialog(PollDialog, { channel })
/** Who voted, starting with one of the answers. */
export const openPollVoters = (message: Message, answer: number) => openDialog(PollVotersDialog, { message, answer })
