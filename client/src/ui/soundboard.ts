import { defineAsyncComponent } from 'vue'
import { openDialog } from './dialogs'

const SoundboardDialog = defineAsyncComponent(() => import('../components/voice/SoundboardDialog.vue'))

export const openSoundboard = () => openDialog(SoundboardDialog)
