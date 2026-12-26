import { shallowRef, type Component } from 'vue'
import type { Channel, Message, User } from '../stores/chat'
import type { Letter } from '../utils/inboxTypes'

/** What a context menu was opened on. */
export type MenuTargets = {
  /** `channelId` is set for somebody in a voice or drive channel. */
  member: { user: User; channelId?: string }
  channel: { channel: Channel }
  /** `categoryId` is null for the channels outside of all categories. */
  category: { categoryId: string | null }
  /** The empty space of the channel list. */
  channelList: Record<string, never>
  message: { message: Message }
  /** A private message. */
  letter: { letter: Letter }
  /** The + next to the message field. */
  composer: { channel: Channel }
}
export type MenuKind = keyof MenuTargets

export type MenuItem = {
  id: string
  label: string
  icon?: Component
  /** Small text on the right, such as On or Off. */
  hint?: string
  color?: string
  danger?: boolean
  disabled?: boolean
  /** For items that toggle something. */
  keepOpen?: boolean
  run?: () => unknown
  /** Shown instead of a button, for sliders and the like. It gets the target as `target` and can emit `close`. */
  component?: Component
}

export type MenuSection = { id: string; title?: string; order: number; items: MenuItem[] }

type Provider<K extends MenuKind> = {
  /** Has to be unique for this kind of menu. */
  id: string
  title?: string
  /** Sections with a lower number come first. */
  order: number
  /** Runs again when something it reads changes. Without items, the section is left out. */
  items: (target: MenuTargets[K]) => MenuItem[]
}

const providers = new Map<MenuKind, Provider<any>[]>()

/** Adds a section to all menus of this kind. Call it once, from the `start` function of a feature. */
export const addMenuSection = <K extends MenuKind>(kind: K, provider: Provider<K>) => {
  const list = (providers.get(kind) ?? []).filter((entry) => entry.id !== provider.id)
  providers.set(kind, [...list, provider].sort((a, b) => a.order - b.order))
}

export const getMenuSections = <K extends MenuKind>(kind: K, target: MenuTargets[K]): MenuSection[] =>
  (providers.get(kind) ?? [])
    .map(({ id, title, order, items }) => ({ id, title, order, items: items(target) }))
    .filter((section) => section.items.length > 0)

export type OpenMenu = { kind: MenuKind; target: MenuTargets[MenuKind]; x: number; y: number; side?: 'above' }
export const openedMenu = shallowRef<OpenMenu | null>(null)

export const closeMenu = () => { openedMenu.value = null }

/** Opens the menu at the pointer, or above it. Without anything to show, a menu that is open closes. */
export const openMenu = <K extends MenuKind>(event: MouseEvent, kind: K, target: MenuTargets[K], side?: 'above') => {
  event.preventDefault()
  event.stopPropagation()
  openedMenu.value = getMenuSections(kind, target).length ? { kind, target, x: event.clientX, y: event.clientY, side } : null
}
