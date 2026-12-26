import { ChartBar } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore } from '../stores/chat'
import { usePollsStore } from '../stores/polls'
import { addMenuSection } from '../ui/menus'
import { addMessageBlock } from '../ui/messageBlocks'
import { openCreatePoll } from '../ui/pollDialogs'
import { canHavePolls } from '../utils/channelRules'
import { getPostingProblem } from '../utils/messageRights'

const PollBlock = defineAsyncComponent(() => import('../components/polls/PollBlock.vue'))

export const startPolls = () => {
  const chat = useChatStore()
  usePollsStore()
  // The text says the same as the poll, for search and for apps that do not know polls.
  addMessageBlock({ id: 'poll', order: 100, shows: (message) => !!message.poll, component: PollBlock, replacesText: () => true })
  addMenuSection('composer', {
    id: 'poll',
    order: 200,
    // Servers without permissions per channel do not know polls either.
    items: ({ channel }) => canHavePolls(channel.type) && chat.hasChannelPermissions && chat.canInChannel(channel.id, 'create_polls') && !getPostingProblem(channel)
      ? [{ id: 'poll', label: 'Create poll', icon: ChartBar, run: () => openCreatePoll(channel) }]
      : []
  })
}
