import { defineAsyncComponent } from 'vue'
import type { Channel } from '../stores/chat'
import { openDialog } from './dialogs'

const VoiceChannelDialog = defineAsyncComponent(() => import('../components/voice/VoiceChannelDialog.vue'))
const TemporaryChannelDialog = defineAsyncComponent(() => import('../components/voice/TemporaryChannelDialog.vue'))
const WhisperDialog = defineAsyncComponent(() => import('../components/voice/WhisperDialog.vue'))

export const openVoiceChannelSettings = (channel: Channel) => openDialog(VoiceChannelDialog, { channel })
export const openCreateTemporaryChannel = (categoryId: string | null) => openDialog(TemporaryChannelDialog, { categoryId })
export const openWhisperDialog = () => openDialog(WhisperDialog)
