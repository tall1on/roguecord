const registeredVideoElements = new Set<HTMLVideoElement>()

export const registerVideoPlaybackElement = (video: HTMLVideoElement): (() => void) => {
  registeredVideoElements.add(video)
  return () => {
    registeredVideoElements.delete(video)
  }
}

export const getRegisteredVideoElements = (): Iterable<HTMLVideoElement> => registeredVideoElements
