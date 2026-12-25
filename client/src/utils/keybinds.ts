/** A key as text, such as `Ctrl+Shift+KeyM`. The last part is a `KeyboardEvent.code`; an empty text is no key. */
export type Binding = string

export type KeybindAction =
  | 'toggleMute' | 'toggleDeafen' | 'pushToTalk' | 'pushToMute' | 'whisper' | 'prioritySpeaker'
  | 'previousChannel' | 'nextChannel' | 'nextUnread' | 'markAllRead' | 'quickSwitcher'

type KeybindInfo = {
  id: KeybindAction
  label: string
  fallback: Binding
  /** Works as long as the key is held. */
  hold?: boolean
  /** Can also work in the desktop app while another window is in front. */
  global?: boolean
  hint?: string
}

export const KEYBINDS: readonly KeybindInfo[] = [
  { id: 'toggleMute', label: 'Mute or unmute', fallback: 'Ctrl+Shift+KeyM', global: true },
  { id: 'toggleDeafen', label: 'Deafen or undeafen', fallback: 'Ctrl+Shift+KeyD', global: true },
  { id: 'pushToTalk', label: 'Push to talk', fallback: 'KeyV', hold: true, global: true },
  { id: 'pushToMute', label: 'Push to mute', fallback: '', hold: true, global: true },
  { id: 'whisper', label: 'Whisper', fallback: '', hold: true, global: true, hint: 'Only the people and channels you chose hear you.' },
  { id: 'prioritySpeaker', label: 'Priority speaker', fallback: '', hold: true, global: true, hint: 'Others become quieter while you talk. Needs a role that allows it.' },
  { id: 'previousChannel', label: 'Previous channel', fallback: 'Alt+ArrowUp' },
  { id: 'nextChannel', label: 'Next channel', fallback: 'Alt+ArrowDown' },
  { id: 'nextUnread', label: 'Next unread channel', fallback: 'Alt+Shift+ArrowDown' },
  { id: 'markAllRead', label: 'Mark all channels as read', fallback: 'Alt+KeyR' },
  { id: 'quickSwitcher', label: 'Quick switcher', fallback: 'Ctrl+KeyK' }
]

type KeyInput = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

const MODIFIERS = [['Ctrl', 'ctrlKey'], ['Alt', 'altKey'], ['Shift', 'shiftKey'], ['Meta', 'metaKey']] as const
export const isModifierCode = (code: string) => /^(Control|Alt|Shift|Meta)(Left|Right)$/.test(code)
const isValidCode = (code: string) => /^[A-Z][A-Za-z0-9]{0,30}$/.test(code)

export const isBinding = (value: unknown): value is Binding => {
  if (typeof value !== 'string') return false
  if (!value) return true
  const parts = value.split('+')
  const code = parts.pop()!
  const order = parts.map((part) => MODIFIERS.findIndex(([name]) => name === part))
  return isValidCode(code) && !MODIFIERS.some(([name]) => name === code) && !(parts.length && isModifierCode(code))
    && order.every((position, index) => position >= 0 && (!index || position > order[index - 1]!))
}

const split = (binding: Binding) => {
  const parts = binding.split('+')
  return { code: parts.pop()!, modifiers: parts }
}
export const getCode = (binding: Binding) => split(binding).code
export const hasModifiers = (binding: Binding) => split(binding).modifiers.length > 0

/** The key that was pressed, with what was held down. A modifier on its own is a key too. */
export const readBinding = (event: KeyInput): Binding => isModifierCode(event.code) || !isValidCode(event.code)
  ? (isValidCode(event.code) ? event.code : '')
  : [...MODIFIERS.filter(([, field]) => event[field]).map(([name]) => name), event.code].join('+')

/** Keys to hold also work while something else is held down, like in a game. */
export const matchesBinding = (binding: Binding, event: KeyInput, hold = false): boolean => {
  if (!binding) return false
  return hold && !hasModifiers(binding) ? event.code === binding : readBinding(event) === binding
}

/** Typing must not trigger anything, so keys without Ctrl, Alt or Meta rest in text fields. */
export const worksWhileTyping = (binding: Binding) => {
  const { code, modifiers } = split(binding)
  return modifiers.some((name) => name !== 'Shift') || /^F\d+$/.test(code)
}

/** The actions that share a key with this one. */
export const findConflicts = (bindings: Record<KeybindAction, Binding>, id: KeybindAction): KeybindAction[] =>
  bindings[id] ? KEYBINDS.map((entry) => entry.id).filter((other) => other !== id && bindings[other] === bindings[id]) : []

const NAMES: Record<string, string> = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', Backquote: '`', Minus: '-', Equal: '=',
  BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: '\'', Comma: ',', Period: '.', Slash: '/',
  ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt', AltRight: 'Right Alt', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
  MetaLeft: 'Left Meta', MetaRight: 'Right Meta'
}

/** For people. `layout` has the letters of their keyboard, where the browser knows them. */
export const formatBinding = (binding: Binding, layout?: ReadonlyMap<string, string> | null): string => {
  if (!binding) return 'Not set'
  const { code, modifiers } = split(binding)
  const letter = layout?.get(code)
  const name = NAMES[code] && !letter ? NAMES[code] : letter?.trim() ? letter.toUpperCase()
    : code.replace(/^(Key|Digit)(?=.$)/, '').replace(/^Numpad/, 'Num ')
  return [...modifiers, name].join('+')
}

/** For the global shortcuts of the desktop app, or null where the system has no such shortcut. */
export const toGlobalShortcut = (binding: Binding): string | null => {
  if (!binding || isModifierCode(binding)) return null
  const { code, modifiers } = split(binding)
  return [...modifiers.map((name) => name === 'Meta' ? 'Super' : name), code].join('+')
}

/** A global shortcut takes its key away from all other programs. */
export const blocksTyping = (binding: Binding) => !!binding && !isModifierCode(binding) && !worksWhileTyping(binding)
  && !/^(F\d+|Pause|ScrollLock|Insert|Media\w+|Audio\w+|Launch\w+|Browser\w+)$/.test(getCode(binding))
