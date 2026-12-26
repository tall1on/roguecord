import { startChannels } from './channels'
import { startJoining } from './joining'
import { startKeybinds } from './keybinds'
import { startMembers } from './members'
import { startMentions } from './mentions'
import { startMessages } from './messages'
import { startModeration } from './moderation'
import { startPermissions } from './permissions'
import { startNotifications } from './notifications'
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
  startModeration()
  startPermissions()
  startMentions()
  startNotifications()
  startJoining()
  startKeybinds()
  startPrivateMessages()
  startPrivateCalls()
}
