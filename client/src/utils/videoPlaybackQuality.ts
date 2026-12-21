import { shallowRef } from 'vue'

const registeredVideoElements = new Set<HTMLVideoElement>()
const intersecting = new Set<HTMLVideoElement>()
export const visibleVideoTiles = shallowRef(new Map<string, DOMRect>())

function updateVisibility() {
  const visible = new Map<string, DOMRect>()
  for (const video of registeredVideoElements) {
    const key = video.closest<HTMLElement>('[data-tile]')?.dataset.tile
    if (!key) continue
    const rect = video.getBoundingClientRect()
    if (document.pictureInPictureElement !== video && (document.hidden || (observer && !intersecting.has(video)) || !rect.width || !rect.height
      || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth
      || (document.fullscreenElement && !document.fullscreenElement.contains(video)))) continue
    visible.set(key, rect)
  }
  visibleVideoTiles.value = visible
}

const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const entry of entries) {
    const video = entry.target as HTMLVideoElement
    if (registeredVideoElements.has(video) && entry.intersectionRatio > 0) intersecting.add(video)
    else intersecting.delete(video)
  }
  updateVisibility()
}, { threshold: 0.001 })
const events = ['visibilitychange', 'fullscreenchange', 'enterpictureinpicture', 'leavepictureinpicture']

export const registerVideoPlaybackElement = (video: HTMLVideoElement): (() => void) => {
  registeredVideoElements.add(video)
  if (registeredVideoElements.size === 1) {
    for (const event of events) document.addEventListener(event, updateVisibility, true)
  }
  observer?.observe(video)
  queueMicrotask(updateVisibility)
  return () => {
    observer?.unobserve(video)
    intersecting.delete(video)
    registeredVideoElements.delete(video)
    if (!registeredVideoElements.size) {
      for (const event of events) document.removeEventListener(event, updateVisibility, true)
    }
    queueMicrotask(updateVisibility)
  }
}

export const getRegisteredVideoElements = (): Iterable<HTMLVideoElement> => registeredVideoElements
