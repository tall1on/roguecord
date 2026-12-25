import { defineAsyncComponent } from 'vue'
import { openDialog } from './dialogs'

const TemporaryChannelDialog = defineAsyncComponent(() => import('../components/voice/TemporaryChannelDialog.vue'))
const WhisperDialog = defineAsyncComponent(() => import('../components/voice/WhisperDialog.vue'))

export const openCreateTemporaryChannel = (categoryId: string | null) => openDialog(TemporaryChannelDialog, { categoryId })
export const openWhisperDialog = () => openDialog(WhisperDialog)
