import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useChatStore } from '../stores/chat'
import { globalKeybinds, useKeybindsStore } from '../stores/keybinds'
import { useNotificationsStore } from '../stores/notifications'
import { useVoiceControlStore } from '../stores/voiceControl'
import { useWebRtcStore } from '../stores/webrtc'
import { useWhisperStore } from '../stores/whisper'
import { openDialog } from '../ui/dialogs'
import { goToChannel } from '../ui/navigation'
import { sortChannels } from '../utils/channelListCore'
import { setGlobalKeys } from '../utils/globalShortcuts'
import { isTauri } from '../utils/isTauri'
import { inPrivateCall } from '../utils/privateCallState'
import { getCode, KEYBINDS, matchesBinding, worksWhileTyping, type Binding, type KeybindAction } from '../utils/keybinds'

const QuickSwitcher = defineAsyncComponent(() => import('../components/dialogs/QuickSwitcher.vue'))

let closeSwitcher: (() => void) | null = null
/** Opens it, or closes it when it is open. */
export const toggleQuickSwitcher = () => {
  if (closeSwitcher) {
    closeSwitcher()
    closeSwitcher = null
    return
  }
  const close = openDialog(QuickSwitcher, { onClosed: () => { closeSwitcher = null } })
  closeSwitcher = close
}

/** Keys the system did not give us, for the settings page. */
export const refusedGlobalKeys = ref<Binding[]>([])
/** Set while the settings page waits for a new key. */
export const isRecordingKey = ref(false)

export const startKeybinds = () => {
  const chat = useChatStore()
  const webrtc = useWebRtcStore()
  const keybinds = useKeybindsStore()
  const notifications = useNotificationsStore()
  const voice = useVoiceControlStore()
  const whisper = useWhisperStore()

  /** Text channels in the order of the list. */
  const readableChannels = () => [null, ...sortChannels(chat.categories).map(({ id }) => id)]
    .flatMap((categoryId) => sortChannels(chat.channels.filter((channel) => (channel.category_id ?? null) === categoryId)))
    .filter(({ type }) => type === 'text' || type === 'rss' || type === 'folder' || type === 'forum')

  const step = (direction: 1 | -1, onlyUnread = false) => {
    const all = readableChannels()
    const unread = new Set(notifications.unreadChannelIds)
    const start = all.findIndex(({ id }) => id === chat.activeChannelId)
    for (let offset = 1; offset <= all.length; offset++) {
      const from = start < 0 && direction < 0 ? 0 : start
      const next = all[(from + direction * offset + all.length * 2) % all.length]!
      if (next.id !== chat.activeChannelId && (!onlyUnread || unread.has(next.id))) return goToChannel(next.id)
    }
  }

  const inCall = () => !!webrtc.activeVoiceChannelId || inPrivateCall.value
  /** Returns whether it did something, so that other keys keep their meaning. */
  const actions: Record<KeybindAction, (pressed: boolean) => boolean> = {
    toggleMute: () => inCall() && (webrtc.toggleMute(), true),
    toggleDeafen: () => inCall() && (webrtc.toggleDeafen(), true),
    pushToTalk: (pressed) => webrtc.holdTalk(pressed),
    pushToMute: (pressed) => webrtc.holdMute(pressed),
    whisper: (pressed) => whisper.hold(pressed),
    prioritySpeaker: (pressed) => voice.setPriority(pressed),
    previousChannel: () => (step(-1), true),
    nextChannel: () => (step(1), true),
    nextUnread: () => (step(1, true), true),
    markAllRead: () => (notifications.markRead(), true),
    quickSwitcher: () => (toggleQuickSwitcher(), true)
  }

  const isTyping = ({ target, code }: KeyboardEvent) => target instanceof HTMLElement
    && (target.isContentEditable || !!target.closest('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select')
      || (code === 'Space' && !!target.closest('button, a, [role="button"], input, summary')))

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.defaultPrevented || event.isComposing || isRecordingKey.value) return
    // AltGr writes characters. Windows reports it as Ctrl+Alt.
    const writes = event.getModifierState('AltGraph') && event.code !== 'AltRight'
    for (const { id, hold } of KEYBINDS) {
      const binding = keybinds.bindings[id]
      if (writes || !matchesBinding(binding, event, hold)) continue
      if (isTyping(event) && !worksWhileTyping(binding)) continue
      // An open dialog has the keyboard for itself, apart from calls.
      if (!hold && id !== 'toggleMute' && id !== 'toggleDeafen' && id !== 'quickSwitcher' && document.querySelector('dialog[open]')) continue
      if (actions[id](true)) event.preventDefault()
    }
  }
  const onKeyUp = (event: KeyboardEvent) => {
    for (const { id, hold } of KEYBINDS) if (hold && keybinds.bindings[id] && event.code === getCode(keybinds.bindings[id])) actions[id](false)
  }
  const releaseAll = () => { for (const { id, hold } of KEYBINDS) if (hold) actions[id](false) }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', releaseAll)
  watch(() => KEYBINDS.filter(({ hold }) => hold).map(({ id }) => keybinds.bindings[id]).join(), releaseAll)

  if (!isTauri()) return
  // While our own window has the focus, its own listeners work and other programs do not lose their keys.
  const focused = ref(document.hasFocus())
  window.addEventListener('focus', () => { focused.value = true })
  window.addEventListener('blur', () => { focused.value = false })
  /** Other programs only lose keys that do something in this call. */
  const isUseful = (id: KeybindAction) => id === 'pushToTalk' ? webrtc.usesTalkKey
    : id === 'whisper' ? whisper.canWhisper && whisper.hasTargets
    : id !== 'prioritySpeaker' || voice.canUsePriority
  const globalBindings = computed(() => !globalKeybinds.value || focused.value || !inCall() ? [] : KEYBINDS
    .filter(({ id, global }) => global && keybinds.bindings[id] && isUseful(id))
    .map(({ id, hold }) => ({ id, hold, binding: keybinds.bindings[id] })))
  watch(globalBindings, async (wanted, before) => {
    if (JSON.stringify(wanted) === JSON.stringify(before)) return
    if (before) releaseAll()
    const refused = await setGlobalKeys(wanted.map(({ id, hold, binding }) => ({
      binding,
      onChange: (pressed) => { if (pressed || hold) actions[id](pressed) }
    })))
    if (wanted.length) refusedGlobalKeys.value = refused
  }, { immediate: true })
}
