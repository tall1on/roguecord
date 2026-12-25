import { defineStore } from 'pinia'
import { computed, watch } from 'vue'
import { isAdminRoleKey, isAllUsersRoleKey } from '../utils/serverPermissions'
import { useChatStore } from './chat'
import { onServerEvent } from './serverEvents'

/** Looking at the server as if the signed-in member had only some roles. It only changes what the app shows. */
export const useRolePreviewStore = defineStore('rolePreviewControl', () => {
  const chat = useChatStore()

  const everyoneId = computed(() => chat.serverRoles.find((role) => isAllUsersRoleKey(role.key))?.id ?? '')
  /** Admins see and may do everything, so there is nothing to look at. Highest first. */
  const choices = computed(() => chat.serverRoles
    .filter((role) => !isAdminRoleKey(role.key) && !isAllUsersRoleKey(role.key))
    .sort((a, b) => b.position - a.position))
  /** Without the role that everybody has anyway. */
  const chosen = computed(() => choices.value.filter((role) => chat.rolePreview?.roleIds.includes(role.id)))

  /** Without any roles, it is the view of a member who has none. */
  const view = (roleIds: string[]) => { chat.send('preview_roles', { role_ids: roleIds.length ? roleIds : [everyoneId.value] }) }
  const leave = () => {
    // Also without a connection.
    chat.send('preview_roles', { role_ids: [] })
    chat.applyRolePreview(null)
  }

  // An open channel that the roles cannot see gives way to one that they can.
  watch(() => chat.rolePreview, (preview) => {
    const channelId = chat.activeMainPanel.channelId
    if (!preview || !channelId || chat.isChannelShown(channelId)) return
    const next = chat.activeServerChannels.find((channel) => channel.type === 'text' || channel.type === 'rss')
    chat.setActiveChannel(next?.id ?? '')
  })

  // The server forgets the view with the connection.
  onServerEvent('channels_list', () => {
    const roleIds = chat.rolePreview?.roleIds
    if (!roleIds) return
    chat.request('preview_roles', { role_ids: roleIds }, (message) => message.type === 'role_preview' ? true : null)
      .catch(() => chat.applyRolePreview(null))
  })

  return { choices, chosen, view, leave }
})
