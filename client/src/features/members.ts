import { ref } from 'vue'
import { useChatStore, type User } from '../stores/chat'
import { useServerTagsStore } from '../stores/serverTags'
import { addMenuSection } from '../ui/menus'

export const startMembers = () => {
  const chat = useChatStore()
  // Tells servers which tag this member wears.
  useServerTagsStore()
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
}
