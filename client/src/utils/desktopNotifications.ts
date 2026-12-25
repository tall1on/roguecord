import { showDesktopWindow } from './desktop'
import { storedRef } from './preferences'

export type NotificationPrivacy = 'text' | 'sender' | 'nothing'
export const desktopNotifications = storedRef('settings:notifications:desktop', false)
export const notificationPrivacy = storedRef<NotificationPrivacy>('settings:notifications:privacy', 'text')

export const canNotify = () => typeof Notification !== 'undefined'

/** Asks for the permission if needed. Returns a text when it does not work here. */
export const enableDesktopNotifications = async (): Promise<string | null> => {
  if (!canNotify()) return 'This browser cannot show notifications.'
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (permission !== 'granted') return 'Notifications are blocked. Allow them for this app in the settings of your browser or system.'
  desktopNotifications.value = true
  return null
}

type Options = { title: string; body: string; tag: string; onOpen: () => void }

export const showDesktopNotification = ({ title, body, tag, onOpen }: Options): boolean => {
  if (!desktopNotifications.value || !canNotify() || Notification.permission !== 'granted') return false
  try {
    // The app plays its own sound.
    const notification = new Notification(title, { body, tag, silent: true, icon: '/roguecord.svg' })
    notification.onclick = () => {
      notification.close()
      window.focus()
      void showDesktopWindow()
      onOpen()
    }
    return true
  } catch {
    // Android only allows them from a service worker.
    return false
  }
}
