const MARGIN = 8

/** Moves a fixed menu so that it stays completely inside the window. */
export const keepMenuInView = (menu: HTMLElement, x: number, y: number) => {
  const { width, height } = menu.getBoundingClientRect()
  return {
    x: Math.max(MARGIN, Math.min(x, window.innerWidth - width - MARGIN)),
    y: Math.max(MARGIN, Math.min(y, window.innerHeight - height - MARGIN))
  }
}
