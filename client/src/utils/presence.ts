import type { PresenceStatus } from '../stores/chat'

export const getPresenceStatusColorClass = (status: PresenceStatus) => {
  switch (status) {
    case 'idle':
      return 'bg-amber-400'
    case 'dnd':
      return 'bg-red-500'
    case 'invisible':
      return 'bg-zinc-600'
    default:
      return 'bg-green-500'
  }
}

export const getPresenceStatusLabel = (status: PresenceStatus) => {
  switch (status) {
    case 'idle':
      return 'Idle'
    case 'dnd':
      return 'DND'
    case 'invisible':
      return 'Offline'
    default:
      return 'Online'
  }
}
