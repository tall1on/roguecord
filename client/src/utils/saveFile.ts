/** Lets the browser save something of this window. It only gets the bytes and a name, so it never opens the file here. */
export const saveFile = (url: string, name: string) => {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
