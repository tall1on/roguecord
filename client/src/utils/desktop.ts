import { isTauri } from './isTauri'

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return null
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return await invoke<T>(command, args)
  } catch (error) {
    console.warn(`Desktop command ${command} failed`, error)
    return null
  }
}

/** Keeps the desktop app from restarting for an update, for example during a call. */
export const setDesktopBusy = (busy: boolean) => call<void>('set_busy', { busy })

/** Brings the window back from the tray. */
export const showDesktopWindow = () => call<void>('show_window')

/** Null where the app cannot start with the system. */
export const getAutostart = () => call<boolean>('get_autostart')
export const setAutostart = async (enabled: boolean) => {
  await call<void>('set_autostart', { enabled })
  return getAutostart()
}
