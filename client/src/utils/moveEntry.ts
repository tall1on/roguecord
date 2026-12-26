/** Swaps an entry of a list with the one before or after it. */
export const moveEntry = <T>(list: T[], index: number, by: -1 | 1) => {
  const other = index + by
  if (other < 0 || other >= list.length) return
  const [entry] = list.splice(index, 1)
  list.splice(other, 0, entry!)
}
