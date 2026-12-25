import type { App, DirectiveBinding, ObjectDirective } from 'vue'
import { escapeHtml } from '../utils/escapeHtml.ts'
import { parseTwemojiTextAsync } from '../utils/twemojiWorkerClient.ts'

type TwemojiParser = {
  parse(text: string, options?: Record<string, unknown>): string
}

type TwemojiDirectiveOptions = {
  className?: string
  tag?: string
  base?: string
  folder?: string
  ext?: string
}

type TwemojiElement = HTMLElement & {
  __roguecordTwemojiSource?: string
  __roguecordTwemojiHtml?: string
  __roguecordTwemojiOptions?: TwemojiDirectiveOptions
  __roguecordTwemojiRenderToken?: number
  __roguecordTwemojiRenderKey?: string | null
  __roguecordTwemojiRenderPromise?: Promise<void> | null
}

const DEFAULT_OPTIONS: Required<TwemojiDirectiveOptions> = {
  className: 'rc-twemoji',
  tag: 'img',
  base: '',
  folder: 'svg',
  ext: '.svg'
}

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

/** For single emojis and short texts as pictures. All other text gets the same look from the font in `style.css`. */
export const installTwemojiDirective = (app: App) => {
  app.directive('twemoji', twemojiDirective)
}
