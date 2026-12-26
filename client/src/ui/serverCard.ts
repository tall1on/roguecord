import { defineAsyncComponent } from 'vue'
import type { WornTag } from '../utils/serverTags'
import { openDialog } from './dialogs'
import { closeMenu } from './menus'

const ServerCardDialog = defineAsyncComponent(() => import('../components/dialogs/ServerCardDialog.vue'))

/** Shows the server behind a tag. Only this asks the other server, so nobody contacts it by just reading. */
export const openServerCard = (tag: WornTag) => {
  closeMenu()
  openDialog(ServerCardDialog, { tag })
}
