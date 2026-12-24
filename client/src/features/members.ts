import { Ban, UserX } from 'lucide-vue-next'
import { defineAsyncComponent, ref } from 'vue'
import { useChatStore, type User } from '../stores/chat'
import { openDialog } from '../ui/dialogs'
import { addMenuSection } from '../ui/menus'

const RemoveMemberDialog = defineAsyncComponent(() => import('../components/dialogs/RemoveMemberDialog.vue'))

export const startMembers = () => {
  const chat = useChatStore()
  const isAssigningRoles = ref(false)
  /** A menu keeps the member it was opened for, whose roles can have changed since. */
  const latest = (user: User) => chat.users.find((entry) => entry.id === user.id) ?? user
  const roleIds = (user: User) => Array.isArray(user.role_ids) ? user.role_ids : []

  const toggleRole = async (user: User, roleId: string) => {
    const member = latest(user)
    const serverId = chat.server?.id
    if (!serverId || isAssigningRoles.value) return
    const current = roleIds(member)
    isAssigningRoles.value = true
    try {
      await chat.assignMemberRoles(serverId, member.id, current.includes(roleId) ? current.filter((id) => id !== roleId) : [...current, roleId])
    } catch (error) {
      console.warn('Could not change the roles:', error)
    } finally {
      isAssigningRoles.value = false
    }
  }

  addMenuSection('member', {
    id: 'roles',
    title: 'Roles',
    order: 500,
    items: ({ user }) => {
      const member = latest(user)
      if (!chat.canManageTargetUser(member, 'manage_roles')) return []
      return chat.getAssignableRoles().map((role) => ({
        id: role.id,
        label: role.name,
        color: role.color || '#71717a',
        hint: roleIds(member).includes(role.id) ? 'On' : 'Off',
        disabled: isAssigningRoles.value,
        keepOpen: true,
        run: () => toggleRole(member, role.id)
      }))
    }
  })

  addMenuSection('member', {
    id: 'moderation',
    order: 900,
    items: ({ user }) => {
      const member = latest(user)
      return [
        ...(chat.canManageTargetUser(member, 'kick_members')
          ? [{ id: 'kick', label: 'Kick', icon: UserX, run: () => openDialog(RemoveMemberDialog, { user: member, action: 'kick' }) }]
          : []),
        ...(chat.canManageTargetUser(member, 'ban_members')
          ? [{ id: 'ban', label: 'Ban', icon: Ban, danger: true, run: () => openDialog(RemoveMemberDialog, { user: member, action: 'ban' }) }]
          : [])
      ]
    }
  })
}
