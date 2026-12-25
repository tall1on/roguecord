import type { ServerRole } from '../stores/chat'
import type { ServerPermission } from './serverPermissions'

export const DEFAULT_ROLE_COLOR = '#9ca3af'

/** A role as the settings edit it. */
export type RoleForm = Pick<ServerRole, 'id' | 'key' | 'name' | 'isDefault' | 'isDeletable' | 'position'> & {
  color: string
  permissions: ServerPermission[]
}

export const toRoleForms = (roles: readonly ServerRole[]): RoleForm[] => roles.map((role) => ({
  id: role.id,
  key: role.key,
  name: role.name,
  color: role.color || DEFAULT_ROLE_COLOR,
  permissions: [...role.permissions],
  isDefault: role.isDefault,
  isDeletable: role.isDeletable,
  position: role.position
}))

const byId = <T extends { id: string }>(list: readonly T[]) => new Map(list.map((entry) => [entry.id, entry]))
const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const samePermissions = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((entry) => b.includes(entry))

export const isRoleChanged = (form: RoleForm, role: ServerRole) =>
  form.name.trim() !== role.name || !sameColor(form.color, role.color || DEFAULT_ROLE_COLOR)
  || form.position !== role.position || !samePermissions(form.permissions, role.permissions)

export const hasRoleChanges = (forms: readonly RoleForm[], roles: readonly ServerRole[]) => {
  const known = byId(roles)
  return forms.length !== roles.length || forms.some((form) => !known.has(form.id) || isRoleChanged(form, known.get(form.id)!))
}

/** The roles as the server has them now, with what was edited since `previous`. */
export const mergeRoles = (forms: readonly RoleForm[], previous: readonly ServerRole[], next: readonly ServerRole[]): RoleForm[] => {
  const edited = byId(forms)
  const old = byId(toRoleForms(previous))
  // Positions only make sense together, so another order on the server wins.
  const sameOrder = next.every((role) => !old.has(role.id) || old.get(role.id)!.position === role.position)
  return toRoleForms(next).map((role) => {
    const form = edited.get(role.id)
    const before = old.get(role.id)
    if (!form || !before) return role
    const added = form.permissions.filter((permission) => !before.permissions.includes(permission))
    const removed = before.permissions.filter((permission) => !form.permissions.includes(permission))
    return {
      ...role,
      name: form.name !== before.name ? form.name : role.name,
      color: sameColor(form.color, before.color) ? role.color : form.color,
      position: sameOrder ? form.position : role.position,
      permissions: [...new Set([...role.permissions, ...added])].filter((permission) => !removed.includes(permission))
    }
  }).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
}
