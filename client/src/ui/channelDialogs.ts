import { defineAsyncComponent } from 'vue'
import type { Channel } from '../stores/chat'
import { openDialog } from './dialogs'

const CreateChannelDialog = defineAsyncComponent(() => import('../components/dialogs/CreateChannelDialog.vue'))
const CreateCategoryDialog = defineAsyncComponent(() => import('../components/dialogs/CreateCategoryDialog.vue'))

export const openCreateChannel = (options: { categoryId: string | null; type?: Channel['type'] }) => openDialog(CreateChannelDialog, options)
export const openCreateCategory = () => openDialog(CreateCategoryDialog)
