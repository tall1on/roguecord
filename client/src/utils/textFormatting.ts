export type TextSelection = { start: number; end: number }
export type TextChange = TextSelection & { text: string; selection: TextSelection }

/** Puts a mark such as ** around the selection, or takes it away if it is already there. */
export const toggleMark = (value: string, { start, end }: TextSelection, mark: string): TextChange => {
  const { length } = mark
  // The marks belong to the text, not the spaces next to it.
  while (start < end && /\s/.test(value[start]!)) start++
  while (end > start && /\s/.test(value[end - 1]!)) end--
  const selected = value.slice(start, end)
  /** How often the character of the mark is there: ** is not * twice. */
  const run = (from: number, step: number) => {
    let count = 0
    while (value[from + count * step] === mark[0]) count++
    return count
  }
  const has = (count: number) => length === 1 ? count % 2 === 1 : count >= 2

  if (has(run(start - 1, -1)) && has(run(end, 1))) {
    return { start: start - length, end: end + length, text: selected, selection: { start: start - length, end: end - length } }
  }
  if (selected.length > length * 2 && has(run(start, 1)) && has(run(end - 1, -1))) {
    return { start, end, text: selected.slice(length, -length), selection: { start, end: end - length * 2 } }
  }
  return { start, end, text: `${mark}${selected}${mark}`, selection: { start: start + length, end: end + length } }
}
