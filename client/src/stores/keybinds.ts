import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { findConflicts, formatBinding, isBinding, KEYBINDS, type Binding, type KeybindAction } from '../utils/keybinds'
import { storedRef } from '../utils/preferences'
import { useWebRtcStore } from './webrtc'

/** Whether mute and push to talk also work while another program is in front. Only in the desktop app. */
export const globalKeybinds = storedRef('settings:globalKeybinds', true)

const isMac = /mac|iphone|ipad/i.test(navigator.platform)

/** The keys of this device. Push to talk lives with the other voice settings. */
export const useKeybindsStore = defineStore('keybinds', () => {
  const webrtc = useWebRtcStore()
  const changed = storedRef<Partial<Record<KeybindAction, Binding>>>('settings:keybinds', {})
  const layout = shallowRef<ReadonlyMap<string, string> | null>(null)
  void (navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } }).keyboard?.getLayoutMap?.()
    .then((map) => { layout.value = map }).catch(() => {})

  const getDefault = (id: KeybindAction): Binding => {
    const { fallback } = KEYBINDS.find((entry) => entry.id === id)!
    return isMac ? fallback.replace(/^Ctrl\+KeyK$/, 'Meta+KeyK') : fallback
  }
  const bindings = computed(() => Object.fromEntries(KEYBINDS.map(({ id }) => {
    const own = id === 'pushToTalk' ? webrtc.voiceSettings.key : changed.value[id]
    return [id, isBinding(own) ? own : getDefault(id)]
  })) as Record<KeybindAction, Binding>)

  const setBinding = (id: KeybindAction, binding: Binding) => {
    if (id === 'pushToTalk') webrtc.voiceSettings.key = binding
    else changed.value = { ...changed.value, [id]: binding }
  }
  const resetBindings = () => {
    changed.value = {}
    webrtc.voiceSettings.key = getDefault('pushToTalk')
  }

  return {
    bindings, setBinding, resetBindings,
    conflictsOf: (id: KeybindAction) => findConflicts(bindings.value, id),
    format: (binding: Binding) => formatBinding(binding, layout.value)
  }
})
