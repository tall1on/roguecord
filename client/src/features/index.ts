import { startAutomod } from './automod'
import { startChannels } from './channels'
import { startExpressions } from './expressions'
import { startEvents } from './events'
import { startCommunity } from './community'
import { startIntegrations } from './integrations'
import { startJoining } from './joining'
import { startKeybinds } from './keybinds'
import { startMembers } from './members'
import { startMentions } from './mentions'
import { startMessages } from './messages'
import { startModeration } from './moderation'
import { startPermissions } from './permissions'
import { startPolls } from './polls'
import { startNotifications } from './notifications'
import { startThreads } from './threads'
import { startPrivateMessages } from './privateMessages'
import { startPrivateCalls } from './privateCalls'
import { startVoice } from './voice'

let started = false

/**
 * Hooks every feature into the app: menu entries, listeners and stores that work in the background.
 * A new feature adds its `start` function here.
 */
export const startFeatures = () => {
  if (started) return
  started = true
  startMembers()
  startVoice()
  startChannels()
  startMessages()
  startPolls()
  startEvents()
  startModeration()
  startPermissions()
  startMentions()
  startNotifications()
  startJoining()
  startIntegrations()
  startKeybinds()
  startExpressions()
  startAutomod()
  startCommunity()
  startThreads()
  startPrivateMessages()
  startPrivateCalls()
}
