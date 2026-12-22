import type { App, DirectiveBinding, ObjectDirective, Plugin } from 'vue'
import { escapeHtml } from '../utils/escapeHtml.ts'
import { parseTwemojiTextAsync } from '../utils/twemojiWorkerClient.ts'

type TwemojiParser = {
  parse(node: Node, options?: Record<string, unknown>): void
  parse(text: string, options?: Record<string, unknown>): string
}

type TwemojiDirectiveOptions = {
  className?: string
  tag?: string
  base?: string
  folder?: string
  ext?: string
}

type TwemojiParseRootOptions = TwemojiDirectiveOptions & {
  forceWithinRoot?: boolean
  selector?: string
  shadowRoots?: Array<ShadowRoot | null | undefined>
}

type TwemojiElement = HTMLElement & {
  __roguecordTwemojiSource?: string
  __roguecordTwemojiHtml?: string
  __roguecordTwemojiOptions?: TwemojiDirectiveOptions
  __roguecordTwemojiRenderToken?: number
  __roguecordTwemojiRenderKey?: string | null
  __roguecordTwemojiRenderPromise?: Promise<void> | null
}

type TwemojiRootElement = HTMLElement & {
  __roguecordTwemojiObserver?: MutationObserver
  __roguecordTwemojiFrame?: number
  __roguecordTwemojiParsing?: boolean
  __roguecordTwemojiInstalled?: boolean
}

type TwemojiParseContainer = ParentNode & {
  querySelectorAll<E extends Element = Element>(selectors: string): NodeListOf<E>
}

const DEFAULT_OPTIONS: Required<TwemojiDirectiveOptions> = {
  className: 'rc-twemoji',
  tag: 'img',
  base: '',
  folder: 'svg',
  ext: '.svg'
}

const GLOBAL_IGNORE_SELECTOR = 'img, svg, canvas, textarea, input, select, option, [contenteditable="true"], [data-no-twemoji]'

let twemojiModulePromise: Promise<TwemojiParser | null> | null = null

const resolveTwemojiParser = (module: unknown): TwemojiParser | null => {
  if (module && typeof module === 'object') {
    const candidate = 'default' in module ? (module as { default?: unknown }).default : module
    if (candidate && typeof candidate === 'object' && typeof (candidate as { parse?: unknown }).parse === 'function') {
      return candidate as TwemojiParser
    }
  }

  return null
}

const loadTwemoji = async (): Promise<TwemojiParser | null> => {
  if (typeof window === 'undefined') {
    return null
  }

  if (!twemojiModulePromise) {
    twemojiModulePromise = import('twemoji')
      .then((module) => resolveTwemojiParser(module))
      .catch(() => null)
  }

  return twemojiModulePromise
}

const getNormalizedText = (value: unknown): string => {
  if (value == null) {
    return ''
  }

  return String(value)
}

const getOptions = (binding: DirectiveBinding<string | TwemojiDirectiveOptions | undefined>): Required<TwemojiDirectiveOptions> => {
  if (typeof binding.value === 'string') {
    return {
      ...DEFAULT_OPTIONS
    }
  }

  return {
    ...DEFAULT_OPTIONS,
    ...(binding.value || {})
  }
}

const getParseOptions = (options: Required<TwemojiDirectiveOptions>) => ({
  base: options.base,
  className: options.className,
  folder: options.folder,
  ext: options.ext
})

export const parseTwemojiWithin = async (
  root: HTMLElement,
  options: TwemojiParseRootOptions = {}
) => {
  const twemoji = await loadTwemoji()
  if (!twemoji) {
    return
  }

  const normalizedOptions: Required<TwemojiDirectiveOptions> = {
    ...DEFAULT_OPTIONS,
    ...options
  }

  const parseContainer = (container: TwemojiParseContainer, includeRoot = false) => {
    const targets = new Set<HTMLElement>()

    if (options.selector) {
      if (includeRoot && root.matches(options.selector)) {
        targets.add(root)
      }

      const selectorTargets = Array.from(container.querySelectorAll<HTMLElement>(options.selector))

      for (const element of selectorTargets) {
        if (options.forceWithinRoot || !shouldSkipGlobalTwemoji(element)) {
          targets.add(element)
        }
      }
    } else {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      let currentNode = walker.nextNode()

      while (currentNode) {
        const parentElement = currentNode.parentElement
        if (
          parentElement &&
          (options.forceWithinRoot || !shouldSkipGlobalTwemoji(parentElement))
        ) {
          targets.add(parentElement)
        }
        currentNode = walker.nextNode()
      }
    }

    for (const element of targets) {
      twemoji.parse(element, getParseOptions(normalizedOptions))
    }
  }

  parseContainer(root, true)

  for (const shadowRoot of options.shadowRoots || []) {
    if (!shadowRoot) {
      continue
    }

    parseContainer(shadowRoot)
  }
}

export const parseTwemojiTextIntoElement = async (
  element: HTMLElement,
  text: string,
  options: TwemojiDirectiveOptions = {}
) => {
  const normalizedOptions: Required<TwemojiDirectiveOptions> = {
    ...DEFAULT_OPTIONS,
    ...options
  }

  await renderTwemoji(element as TwemojiElement, text, normalizedOptions)
}

const getRenderKey = (text: string, options: Required<TwemojiDirectiveOptions>): string => {
  return JSON.stringify([
    text,
    options.className,
    options.tag,
    options.base,
    options.folder,
    options.ext
  ])
}

const renderTwemojiInternal = async (
  element: TwemojiElement,
  text: string,
  options: Required<TwemojiDirectiveOptions>,
  token: number
): Promise<void> => {
  const wasConnected = element.isConnected
  const isCurrent = () => (
    element.__roguecordTwemojiRenderToken === token &&
    (!wasConnected || element.isConnected)
  )
  const parseOptions = getParseOptions(options)
  // Twemoji returns everything that is not an emoji unchanged, and the text comes from other users.
  const escapedText = escapeHtml(text)

  let nextHtml: string | null = null
  try {
    nextHtml = await parseTwemojiTextAsync(escapedText, parseOptions)
  } catch (_error) {
    nextHtml = null
  }

  if (nextHtml === null) {
    if (!isCurrent()) return
    const twemoji = await loadTwemoji()
    if (!isCurrent()) return
    if (!twemoji) {
      element.textContent = text
      element.__roguecordTwemojiSource = text
      element.__roguecordTwemojiOptions = options
      element.__roguecordTwemojiHtml = element.innerHTML
      return
    }

    nextHtml = twemoji.parse(escapedText, parseOptions)
  }

  if (!isCurrent()) return

  if (
    element.__roguecordTwemojiSource === text &&
    element.__roguecordTwemojiHtml === nextHtml &&
    element.__roguecordTwemojiOptions?.className === options.className &&
    element.__roguecordTwemojiOptions?.tag === options.tag
  ) {
    return
  }

  element.innerHTML = nextHtml
  element.__roguecordTwemojiSource = text
  element.__roguecordTwemojiHtml = nextHtml
  element.__roguecordTwemojiOptions = options
}

const renderTwemoji = (
  element: TwemojiElement,
  text: string,
  options: Required<TwemojiDirectiveOptions>
): Promise<void> => {
  const renderKey = getRenderKey(text, options)

  if (
    element.__roguecordTwemojiRenderPromise &&
    element.__roguecordTwemojiRenderKey === renderKey
  ) {
    return element.__roguecordTwemojiRenderPromise
  }

  const token = (element.__roguecordTwemojiRenderToken || 0) + 1
  element.__roguecordTwemojiRenderToken = token
  element.__roguecordTwemojiRenderKey = renderKey

  let promise: Promise<void> | null = null
  promise = renderTwemojiInternal(element, text, options, token).finally(() => {
    if (element.__roguecordTwemojiRenderPromise === promise) {
      element.__roguecordTwemojiRenderPromise = null
      element.__roguecordTwemojiRenderKey = null
    }
  })
  element.__roguecordTwemojiRenderPromise = promise
  return promise
}

const updateElement = (element: TwemojiElement, binding: DirectiveBinding<string | TwemojiDirectiveOptions | undefined>) => {
  const sourceText = getNormalizedText(binding.arg ? binding.arg : binding.value)
  const fallbackText = typeof binding.value === 'string' ? binding.value : ''
  const text = sourceText || fallbackText || getNormalizedText(element.textContent)
  const options = getOptions(binding)

  void renderTwemoji(element, text, options)
}

const twemojiDirective: ObjectDirective<TwemojiElement, string | TwemojiDirectiveOptions | undefined> = {
  mounted(element, binding) {
    updateElement(element, binding)
  },
  updated(element, binding) {
    updateElement(element, binding)
  },
  unmounted(element) {
    element.__roguecordTwemojiRenderToken = (element.__roguecordTwemojiRenderToken || 0) + 1
    element.__roguecordTwemojiRenderKey = null
    element.__roguecordTwemojiRenderPromise = null
  }
}

const shouldSkipGlobalTwemoji = (node: Node): boolean => {
  if (!(node instanceof HTMLElement)) {
    return false
  }

  return node.matches(GLOBAL_IGNORE_SELECTOR) || Boolean(node.closest(GLOBAL_IGNORE_SELECTOR))
}

const scheduleGlobalParse = (root: TwemojiRootElement, parse: () => void) => {
  if (typeof window === 'undefined' || root.__roguecordTwemojiFrame != null) {
    return
  }

  root.__roguecordTwemojiFrame = window.requestAnimationFrame(() => {
    root.__roguecordTwemojiFrame = undefined
    parse()
  })
}

const installGlobalTwemoji = async (root: TwemojiRootElement) => {
  if (root.__roguecordTwemojiInstalled) {
    return
  }

  root.__roguecordTwemojiInstalled = true

  const twemoji = await loadTwemoji()
  if (!twemoji || typeof MutationObserver === 'undefined') {
    root.__roguecordTwemojiInstalled = false
    return
  }

  const parseRoot = () => {
    if (root.__roguecordTwemojiParsing) {
      return
    }

    root.__roguecordTwemojiParsing = true
    try {
      twemoji.parse(root, getParseOptions(DEFAULT_OPTIONS))
    } finally {
      root.__roguecordTwemojiParsing = false
    }
  }

  parseRoot()

  const observer = new MutationObserver((mutations) => {
    if (root.__roguecordTwemojiParsing) {
      return
    }

    const hasRelevantChange = mutations.some((mutation) => {
      if (mutation.type === 'characterData') {
        return !shouldSkipGlobalTwemoji(mutation.target.parentNode || mutation.target)
      }

      if (mutation.type === 'childList') {
        const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes]
        return changedNodes.some((node) => !shouldSkipGlobalTwemoji(node))
      }

      return false
    })

    if (hasRelevantChange) {
      scheduleGlobalParse(root, parseRoot)
    }
  })

  observer.observe(root, {
    childList: true,
    characterData: true,
    subtree: true
  })

  root.__roguecordTwemojiObserver = observer
}

const globalTwemojiPlugin: Plugin = {
  install(app: App) {
    app.directive('twemoji', twemojiDirective)

    const originalMount = app.mount
    app.mount = ((containerOrSelector: Element | string) => {
      const mounted = originalMount(containerOrSelector)
      let root: Element | null = null

      if (typeof containerOrSelector === 'string') {
        root = document.querySelector(containerOrSelector)
      } else {
        root = containerOrSelector
      }

      if (root instanceof HTMLElement) {
        void installGlobalTwemoji(root)
      }

      return mounted
    }) as typeof app.mount
  }
}

export const installTwemojiDirective = (app: App) => {
  app.use(globalTwemojiPlugin)
}
