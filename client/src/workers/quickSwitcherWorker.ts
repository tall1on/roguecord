import { searchSwitcher, type SwitcherEntry } from '../utils/quickSwitcherCore'

// The list stays here, so that only the text has to be sent for every letter.
let entries: SwitcherEntry[] = []

self.addEventListener('message', ({ data }: MessageEvent<{ entries?: SwitcherEntry[]; query: string; id: number }>) => {
  if (data.entries) entries = data.entries
  self.postMessage({ id: data.id, results: searchSwitcher(entries, data.query) })
})
