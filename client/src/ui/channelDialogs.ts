import { defineAsyncComponent } from 'vue'
import type { ChannelSettingsTarget } from '../components/settings/channelSections'
import type { Channel } from '../stores/chat'
import { openDialog } from './dialogs'

const CreateChannelDialog = defineAsyncComponent(() => import('../components/dialogs/CreateChannelDialog.vue'))
const CreateCategoryDialog = defineAsyncComponent(() => import('../components/dialogs/CreateCategoryDialog.vue'))
const ChannelSettingsDialog = defineAsyncComponent(() => import('../components/dialogs/ChannelSettingsDialog.vue'))
const ExplainPermissionsDialog = defineAsyncComponent(() => import('../components/dialogs/ExplainPermissionsDialog.vue'))
const RolePreviewDialog = defineAsyncComponent(() => import('../components/dialogs/RolePreviewDialog.vue'))

export const openCreateChannel = (options: { categoryId: string | null; type?: Channel['type'] }) => openDialog(CreateChannelDialog, options)
export const openCreateCategory = () => openDialog(CreateCategoryDialog)
/** Without a section, the first page opens. */
export const openChannelSettings = (target: ChannelSettingsTarget, section?: string) => openDialog(ChannelSettingsDialog, { target, section })
/** Why a member may do something in a channel or not. */
export const openExplainPermissions = (start: { userId?: string; channelId?: string }) => openDialog(ExplainPermissionsDialog, start)
/** The roles the server is viewed as, and what they allow. */
export const openRolePreview = () => openDialog(RolePreviewDialog)
