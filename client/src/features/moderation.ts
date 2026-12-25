import { Ban, Clock, Flag, PencilLine, UserX } from 'lucide-vue-next'
import { defineAsyncComponent } from 'vue'
import { useChatStore, type Message, type User } from '../stores/chat'
import { isBuiltInUser, useModerationStore } from '../stores/moderation'
import { onServerEvent, onServerReset } from '../stores/serverEvents'
import { openDialog } from '../ui/dialogs'
import { addMenuSection, type MenuItem } from '../ui/menus'
import { normalizeDisplayDate } from '../utils/chatViewCore'
import MemberInfo from '../components/moderation/MemberInfo.vue'

const RemoveMemberDialog = defineAsyncComponent(() => import('../components/dialogs/RemoveMemberDialog.vue'))
const TimeoutDialog = defineAsyncComponent(() => import('../components/dialogs/TimeoutDialog.vue'))
const NicknameDialog = defineAsyncComponent(() => import('../components/dialogs/NicknameDialog.vue'))
const ReportDialog = defineAsyncComponent(() => import('../components/dialogs/ReportDialog.vue'))

/** Kick, ban and timeout, as far as the signed-in member may do that to somebody. Also used for complaints. */
export const getModerationItems = (user: User): MenuItem[] => {
  const chat = useChatStore()
  const moderation = useModerationStore()
  if (isBuiltInUser(user)) return []
  const items: MenuItem[] = []
  if (moderation.supported && chat.canManageTargetUser(user, 'timeout_members') && !chat.userIsAdmin(user)) {
    const label = moderation.timeouts.has(user.id) ? 'Change timeout' : 'Time out'
    items.push({ id: 'timeout', label, icon: Clock, run: () => openDialog(TimeoutDialog, { user }) })
  }
  if (chat.canManageTargetUser(user, 'kick_members')) {
    items.push({ id: 'kick', label: 'Kick', icon: UserX, run: () => openDialog(RemoveMemberDialog, { user, action: 'kick' }) })
  }
  if (chat.canManageTargetUser(user, 'ban_members')) {
    items.push({ id: 'ban', label: 'Ban', icon: Ban, danger: true, run: () => openDialog(RemoveMemberDialog, { user, action: 'ban' }) })
  }
  return items
}

/** Messages carry the name of their author, so a new name has to reach those that are already loaded. */
const renameInMessages = ({ id, username }: User) => {
  const chat = useChatStore()
  const isOld = (user?: { id: string; username: string } | null) => user?.id === id && user.username !== username
  for (const [channelId, messages] of Object.entries(chat.messages)) {
    if (!messages.some((message) => isOld(message.user) || isOld(message.reply_to_message?.user))) continue
    chat.messages[channelId] = messages.map((message): Message => {
      const reply = message.reply_to_message
      return {
        ...message,
        ...(message.user && isOld(message.user) ? { user: { ...message.user, username } } : {}),
        ...(reply?.user && isOld(reply.user) ? { reply_to_message: { ...reply, user: { ...reply.user, username } } } : {})
      }
    })
  }
}

/** The server does not name every message that went with a member. */
const forgetMessages = (payload: any) => {
  const chat = useChatStore()
  if (payload.deleteMode !== 'all' && payload.deleteMode !== 'hours') return
  const since = payload.deleteMode === 'all' ? 0 : Date.now() - (Number(payload.deleteHours) || 1) * 3_600_000
  for (const [channelId, messages] of Object.entries(chat.messages)) {
    for (const message of messages) {
      if (message.user_id === payload.userId && normalizeDisplayDate(message.created_at).getTime() >= since) chat.removeMessageFromChannel(channelId, message.id)
    }
  }
}

export const startModeration = () => {
  const chat = useChatStore()
  const moderation = useModerationStore()
  /** A menu keeps the member it was opened for, who can have changed since. */
  const latest = (user: User) => chat.users.find((entry) => entry.id === user.id) ?? user
  const isSelf = (id: string) => id === chat.currentUser?.id

  onServerEvent('authenticated', () => { chat.requestModerationState() })
  onServerEvent('moderation_state', moderation.apply)
  onServerEvent('user_updated', ({ user }) => { if (user) renameInMessages(user) })
  onServerEvent('member_removed', forgetMessages)
  onServerReset(moderation.reset)

  addMenuSection('member', {
    id: 'info',
    title: 'Member',
    order: 50,
    items: ({ user }) => {
      const member = latest(user)
      return member.nickname || moderation.timeouts.has(member.id) ? [{ id: 'info', label: 'Member', component: MemberInfo }] : []
    }
  })

  addMenuSection('member', {
    id: 'member-actions',
    order: 600,
    items: ({ user }) => {
      const member = latest(user)
      if (!moderation.supported || isBuiltInUser(member)) return []
      const items: MenuItem[] = []
      const canRename = isSelf(member.id)
        ? chat.currentUserHasPermission('change_nickname') || chat.currentUserHasPermission('manage_nicknames')
        : chat.canManageTargetUser(member, 'manage_nicknames')
      if (canRename) items.push({ id: 'nickname', label: 'Change nickname', icon: PencilLine, run: () => openDialog(NicknameDialog, { user: member }) })
      if (!isSelf(member.id)) items.push({ id: 'report', label: 'Report member', icon: Flag, run: () => openDialog(ReportDialog, { user: member }) })
      return items
    }
  })

  addMenuSection('member', { id: 'moderation', order: 900, items: ({ user }) => getModerationItems(latest(user)) })

  addMenuSection('message', {
    id: 'report',
    order: 800,
    items: ({ message }) => {
      const author = chat.users.find(({ id }) => id === message.user_id) ?? message.user
      if (!moderation.supported || !author || isSelf(message.user_id) || isBuiltInUser(author)) return []
      return [{ id: 'report', label: 'Report message', icon: Flag, run: () => openDialog(ReportDialog, { user: author, message }) }]
    }
  })
}
