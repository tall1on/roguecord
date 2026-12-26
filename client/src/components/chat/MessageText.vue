<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue'
import { useChatStore } from '../../stores/chat'
import { useEventsStore } from '../../stores/events'
import { openDialog } from '../../ui/dialogs'
import { openEvents } from '../../ui/eventDialogs'
import { openMenu } from '../../ui/menus'
import { highlightCodeInWorker } from '../../utils/chatViewWorkerClient'
import { readEventLink } from '../../utils/events'
import { isTrustedLinkHost } from '../../utils/linkTrust'
import { useNow } from '../../composables/useNow'
import { getHour12 } from '../../utils/timeFormat'
import { formatTimestamp, type TimeFormat } from '../../utils/timestamps'
import './messageText.css'

// The HTML comes from `renderMessageHtml`. What can be clicked in it is handled here, for the whole text.
const props = defineProps<{ html: string }>()

const ExternalLinkDialog = defineAsyncComponent(() => import('../dialogs/ExternalLinkDialog.vue'))
const chatStore = useChatStore()
const events = useEventsStore()
const root = ref<HTMLElement | null>(null)

/** The text of an element, with the emojis that became pictures. */
const readText = (element: Node): string => element instanceof HTMLImageElement
  ? element.alt
  : element.nodeType === Node.TEXT_NODE ? element.textContent ?? '' : [...element.childNodes].map(readText).join('')

const reveal = (spoiler: HTMLElement) => {
  spoiler.classList.add('is-open')
  spoiler.removeAttribute('role')
  spoiler.removeAttribute('aria-label')
  // Keeps the focus where it is.
  spoiler.tabIndex = -1
  spoiler.firstElementChild?.removeAttribute('inert')
  spoiler.firstElementChild?.removeAttribute('aria-hidden')
}

const copyCode = async (button: HTMLElement) => {
  const code = button.closest('.msg-block')?.querySelector('code')
  if (!code) return
  let label = 'Copied'
  try {
    await navigator.clipboard.writeText(readText(code))
  } catch {
    label = 'Not copied'
  }
  button.textContent = label
  setTimeout(() => { button.textContent = 'Copy' }, 1500)
}

const openChannel = (id: string) => {
  const channel = chatStore.channels.find((entry) => entry.id === id)
  if (!channel) return
  // A call is only shown, not joined.
  if (channel.type === 'voice' || channel.type === 'drive') chatStore.setActiveVoicePanel(id)
  else chatStore.setActiveChannel(id)
}

const openMember = (event: MouseEvent, id: string) => {
  const user = chatStore.users.find((entry) => entry.id === id)
  if (user) openMenu(event, 'member', { user })
}

const onClick = (event: MouseEvent) => {
  const target = event.target as Element
  const spoiler = target.closest<HTMLElement>('.msg-spoiler:not(.is-open)')
  if (spoiler) {
    event.preventDefault()
    if (event.button === 0) reveal(spoiler)
    return
  }
  const link = target.closest<HTMLAnchorElement>('a[data-masked]')
  if (link) {
    if (event.button > 1 || isTrustedLinkHost(link.host)) return
    event.preventDefault()
    openDialog(ExternalLinkDialog, { url: link.href })
    return
  }
  if (event.button !== 0) return
  const eventId = readEventLink(target.closest<HTMLAnchorElement>('a[href]')?.href ?? '')
  if (eventId && events.events.has(eventId)) {
    event.preventDefault()
    openEvents(eventId)
    return
  }
  const element = target.closest<HTMLElement>('[data-copy], [data-user], [data-channel]')
  if (!element) return
  if (element.dataset.user) openMember(event, element.dataset.user)
  else if (element.dataset.channel) openChannel(element.dataset.channel)
  else void copyCode(element)
}

const onKeydown = (event: KeyboardEvent) => {
  const target = event.target as HTMLElement
  if ((event.key !== 'Enter' && event.key !== ' ') || target.getAttribute('role') !== 'button') return
  event.preventDefault()
  const { left, bottom } = target.getBoundingClientRect()
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: left, clientY: bottom }))
}

const onContextMenu = (event: MouseEvent) => {
  const id = (event.target as Element).closest<HTMLElement>('[data-user]')?.dataset.user
  if (id) openMember(event, id)
}

// The colours of code come later from the worker, because the languages are not part of the main bundle.
watch([root, () => props.html], () => {
  for (const code of root.value?.querySelectorAll<HTMLElement>('code[data-lang]') ?? []) {
    highlightCodeInWorker(readText(code), code.dataset.lang!)
      .then((html) => { if (html !== null && code.isConnected) code.innerHTML = html })
      .catch(() => {})
  }
}, { flush: 'post' })

const isRelative = () => props.html.includes('data-format="R"')
const now = useNow(isRelative)
watch([root, () => props.html, () => isRelative() && now.value, getHour12], () => {
  for (const time of root.value?.querySelectorAll<HTMLTimeElement>('time[data-format]') ?? []) {
    const at = Date.parse(time.dateTime)
    const text = formatTimestamp(at, time.dataset.format as TimeFormat, getHour12(), now.value)
    if (time.textContent !== text) time.textContent = text
    time.title = formatTimestamp(at, 'F', getHour12())
  }
}, { flush: 'post' })
</script>

<template>
  <div ref="root" class="msg-text" @click="onClick" @auxclick="onClick" @keydown="onKeydown" @contextmenu="onContextMenu" v-html="html"></div>
</template>
