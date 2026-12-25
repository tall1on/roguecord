import { markRaw, shallowReactive, type Component } from 'vue'

export type OpenDialog = { id: number; component: Component; props: Record<string, unknown> }

export const openDialogs = shallowReactive<OpenDialog[]>([])
let nextId = 1

export const closeDialog = (id: number) => {
  const index = openDialogs.findIndex((dialog) => dialog.id === id)
  if (index >= 0) openDialogs.splice(index, 1)
}

/**
 * Shows a component above everything else until it emits `close`. Use `DialogFrame` inside it for the usual look.
 * Returns a function that closes it.
 */
export const openDialog = (component: Component, props: Record<string, unknown> = {}) => {
  const id = nextId++
  openDialogs.push({ id, component: markRaw(component), props })
  return () => closeDialog(id)
}
