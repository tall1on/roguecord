import type { Message, User } from '../stores/chat'

/** Whether a message is meant for this member: by name, through one of their roles, or for everyone. */
export const mentionsUser = (message: Pick<Message, 'mentions'>, user: Pick<User, 'id' | 'role_ids'> | null | undefined): boolean => {
  const { mentions } = message
  if (!mentions || !user) return false
  return mentions.everyone || mentions.users.includes(user.id) || mentions.roles.some((id) => user.role_ids?.includes(id))
}
