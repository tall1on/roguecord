import { Eye, ShieldQuestion } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import { useRolePreviewStore } from '../stores/rolePreview'
import { openExplainPermissions, openRolePreview } from '../ui/channelDialogs'
import { addMenuSection } from '../ui/menus'

export const startPermissions = () => {
  const chat = useChatStore()
  useRolePreviewStore()

  addMenuSection('member', {
    id: 'permissions',
    order: 700,
    items: ({ user, channelId }) => {
      const id = channelId ?? chat.activeMainPanel.channelId ?? undefined
      const allowed = chat.currentUserHasPermission('manage_roles') || (!!id && chat.canInChannel(id, 'manage_channels'))
      return chat.hasChannelPermissions && allowed
        ? [{ id: 'explain', label: 'Check permissions', icon: ShieldQuestion, run: () => openExplainPermissions({ userId: user.id, channelId: id }) }]
        : []
    }
  })

  addMenuSection('channelList', {
    id: 'preview',
    order: 700,
    items: () => chat.hasChannelPermissions && !chat.rolePreview && chat.currentUserHasPermission('manage_roles')
      ? [{ id: 'preview', label: 'View server as a role', icon: Eye, run: openRolePreview }]
      : []
  })
}
