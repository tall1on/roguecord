const HOLD_MS = 450
const MOVE_TOLERANCE_PX = 10

/** iPhones and iPads never send `contextmenu`, which leaves every right-click menu out of reach. */
export const needsLongPressMenu = (): boolean => /iP(hone|ad|od)/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** Sends the missing `contextmenu` event after a long press. */
export const installLongPressMenu = () => {
  let timer: number | undefined
  let startX = 0
  let startY = 0
  let opened = false
  const cancel = () => window.clearTimeout(timer)

  document.addEventListener('touchstart', (event) => {
    cancel()
    opened = false
    const touch = event.touches[0]
    const target = event.target
    if (event.touches.length !== 1 || !touch || !(target instanceof Element)) return
    // Text fields and media keep the system's own long press.
    if (target.closest('input, textarea, select, video, audio')) return
    startX = touch.clientX
    startY = touch.clientY
    timer = window.setTimeout(() => {
      // A handled event reports false, like a native one whose default was prevented.
      opened = !target.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: startX, clientY: startY, button: 2
      }))
    }, HOLD_MS)
  }, { passive: true })

  document.addEventListener('touchmove', (event) => {
    const touch = event.touches[0]
    if (!touch || Math.hypot(touch.clientX - startX, touch.clientY - startY) > MOVE_TOLERANCE_PX) cancel()
  }, { passive: true })

  document.addEventListener('touchend', (event) => {
    cancel()
    // Otherwise the click that follows would close the menu again.
    if (opened) event.preventDefault()
    opened = false
  }, { passive: false })
  document.addEventListener('touchcancel', cancel)
}
