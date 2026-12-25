import { onBeforeUnmount, watch, type Ref } from 'vue'
import { findSearchTerms, getSearchTerms } from '../utils/messageSearchCore'

const NAME = 'message-search'
type HighlightRegistry = { set: (name: string, highlight: object) => void; delete: (name: string) => void }

/**
 * Marks the words of a search in the texts below `root` that match `selector`. The browser paints them without any change
 * to the page; those that cannot do that show the results without marks.
 */
export const useSearchHighlight = (root: Ref<HTMLElement | null>, selector: string, query: () => string, shown: () => unknown) => {
  const registry = (window as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights
  const Highlight = (window as { Highlight?: new (...ranges: Range[]) => object }).Highlight
  if (!registry || !Highlight) return

  watch([root, shown], () => {
    registry.delete(NAME)
    const terms = getSearchTerms(query())
    if (!root.value || !terms.length) return
    const ranges: Range[] = []
    for (const element of root.value.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const [start, end] of findSearchTerms(node.nodeValue ?? '', terms)) {
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, end)
          ranges.push(range)
        }
      }
    }
    if (ranges.length) registry.set(NAME, new Highlight(...ranges))
  }, { flush: 'post' })
  onBeforeUnmount(() => registry.delete(NAME))
}
