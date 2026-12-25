import { onScopeDispose, ref } from 'vue'

type FileDropOptions = {
  isAllowed: () => boolean
  onFiles: (files: File[]) => void
  onFolders: () => void
}

/** Files can be dropped anywhere in the window. Tells whether some are being dragged over it. */
export const useFileDrop = ({ isAllowed, onFiles, onFolders }: FileDropOptions) => {
  const isDragging = ref(false)
  let depth = 0

  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false
  const isActive = () => isAllowed() && !document.querySelector('dialog[open]')
  const stop = () => {
    depth = 0
    isDragging.value = false
  }

  const onEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    depth++
    isDragging.value = isActive()
  }
  const onLeave = (event: DragEvent) => {
    if (hasFiles(event) && --depth <= 0) stop()
  }
  const onOver = (event: DragEvent) => {
    if (!hasFiles(event) || event.defaultPrevented) return
    // Otherwise the browser opens the file instead of the app.
    event.preventDefault()
    event.dataTransfer!.dropEffect = isActive() ? 'copy' : 'none'
  }
  const onDrop = (event: DragEvent) => {
    stop()
    if (!hasFiles(event) || event.defaultPrevented) return
    event.preventDefault()
    if (!isActive()) return
    const entries = [...event.dataTransfer!.items].filter(({ kind }) => kind === 'file')
      .map((item) => ({ file: item.getAsFile(), isFolder: item.webkitGetAsEntry?.()?.isDirectory === true }))
    const files = entries.flatMap(({ file, isFolder }) => file && !isFolder ? [file] : [])
    if (entries.some(({ isFolder }) => isFolder)) onFolders()
    if (files.length) onFiles(files)
  }

  window.addEventListener('dragenter', onEnter)
  window.addEventListener('dragleave', onLeave)
  window.addEventListener('dragover', onOver)
  window.addEventListener('drop', onDrop)
  onScopeDispose(() => {
    window.removeEventListener('dragenter', onEnter)
    window.removeEventListener('dragleave', onLeave)
    window.removeEventListener('dragover', onOver)
    window.removeEventListener('drop', onDrop)
  })
  return isDragging
}
