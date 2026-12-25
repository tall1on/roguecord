import { ListChecks } from 'lucide-vue-next'
import { defineAsyncComponent, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { useCommunityStore } from '../stores/community'
import { onServerEvent, onServerReset } from '../stores/serverEvents'
import { openDialog } from '../ui/dialogs'
import { addMenuSection } from '../ui/menus'
import { openUserSettings } from '../ui/settings'

const NewcomerDialog = defineAsyncComponent(() => import('../components/community/NewcomerDialog.vue'))

/** Rules, questions and welcome for new members. */
export const startCommunity = () => {
  const chat = useChatStore()
  const community = useCommunityStore()
  let close: (() => void) | null = null

  onServerEvent('authenticated', () => { chat.send('get_community_state') })
  onServerEvent('community_state', community.apply)
  onServerReset(community.reset)

  watch(() => community.nextStep !== null && !community.isPostponed, (needed) => {
    close?.()
    close = needed ? openDialog(NewcomerDialog) : null
  })

  addMenuSection('channelList', {
    id: 'community',
    order: 300,
    items: () => community.state.questions && !community.nextStep
      ? [{ id: 'roles-and-channels', label: 'Roles & channels', icon: ListChecks, run: () => openUserSettings('server-roles') }]
      : []
  })
}
