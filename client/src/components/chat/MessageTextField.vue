<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useTouchPhone } from '../../composables/usePhoneLayout'
import { useSuggestions } from '../../composables/useSuggestions'
import { useExpressionsStore } from '../../stores/expressions'
import type { SuggestionCandidate } from '../../utils/composerSuggestions'
import { searchEmojis } from '../../utils/emojiWorkerClient'
import { toggleMark, type TextChange } from '../../utils/textFormatting'
import SuggestionList from './SuggestionList.vue'

/**
 * Where messages are written and edited: grows with the text, completes names and emojis, and knows the shortcuts for
 * formatting. The text has names; `toStored` and `toEditable` of the message text store turn them into ids and back.
 */
defineOptions({ inheritAttrs: false })
const text = defineModel<string>({ required: true })
const props = defineProps<{ channelId?: string; label: string; placeholder?: string; disabled?: boolean; commands?: boolean }>()
/** Without a channel there is nobody to mention, only emojis. `cancel` is Escape without anything to close first. */
const emit = defineEmits<{ submit: []; cancel: [] }>()

const isTouchPhone = useTouchPhone()
const expressions = useExpressionsStore()
const field = ref<HTMLTextAreaElement | null>(null)
const listId = useId()
const opensDown = ref(false)
const { trigger, suggestions, activeIndex, update, hide, dismiss, move } = useSuggestions(() => props.channelId, () => props.commands)
const isListOpen = computed(() => suggestions.value.length > 0 && !props.disabled)

const fitHeight = () => {
  const element = field.value
  if (!element) return
  element.style.height = 'auto'
  // Nothing has a height while a phone shows the lists instead.
  if (element.scrollHeight) element.style.height = `${element.scrollHeight}px`
}

const updateSuggestions = () => {
  const element = field.value
  if (!element) return
  const isSelecting = element.selectionStart !== element.selectionEnd
  update(element.value, isSelecting || document.activeElement !== element ? null : element.selectionStart)
  const { top, bottom } = element.getBoundingClientRect()
  opensDown.value = top < 320 && window.innerHeight - bottom > top
}

/** Changes a part of the text so that undo still works. */
const change = ({ start, end, text: inserted, selection }: TextChange) => {
  const element = field.value
  if (!element) return
  element.focus()
  element.setSelectionRange(start, end)
  if (!document.execCommand(inserted ? 'insertText' : 'delete', false, inserted)) {
    element.setRangeText(inserted, start, end, 'end')
    text.value = element.value
  }
  element.setSelectionRange(selection.start, selection.end)
}

/** Writes at the cursor, for the emoji picker and the like. A word gets a space in front of it if it needs one. */
const insert = (added: string, asWord = false) => {
  const element = field.value
  if (!element) return
  const { selectionStart: start, selectionEnd: end } = element
  const inserted = asWord && /\S$/.test(element.value.slice(0, start)) ? ` ${added}` : added
  change({ start, end, text: inserted, selection: { start: start + inserted.length, end: start + inserted.length } })
  updateSuggestions()
}

const pick = (candidate: SuggestionCandidate) => {
  const element = field.value
  const current = trigger.value
  if (!element || !current) return
  const end = current.start + 1 + current.query.length
  if (candidate.run) {
    hide()
    change({ start: current.start, end, text: '', selection: { start: current.start, end: current.start } })
    return candidate.run()
  }
  const inserted = /\s/.test(element.value[end] ?? '') ? candidate.insert : `${candidate.insert} `
  dismiss()
  change({ start: current.start, end, text: inserted, selection: { start: current.start + inserted.length, end: current.start + inserted.length } })
}

/** The second colon of :smile: ends the name of an emoji. */
const completeEmoji = async (value: string, cursor: number) => {
  const match = /(?:^|[\s([{"'*_~|>]):([\w+-]{2,40}):$/.exec(value.slice(Math.max(0, cursor - 50), cursor))
  if (!match) return
  const name = match[1]!
  // Those of the server keep their name in the text.
  if (props.channelId && expressions.emojisByName.has(name.toLowerCase())) return
  const [found] = await searchEmojis(name, 1).catch(() => [])
  const start = cursor - name.length - 2
  if (found?.names[0] !== name.toLowerCase() || field.value?.value !== value || field.value.selectionStart !== cursor) return
  change({ start, end: cursor, text: found.emoji, selection: { start: start + found.emoji.length, end: start + found.emoji.length } })
}

const onInput = (event: Event) => {
  const element = event.target as HTMLTextAreaElement
  text.value = element.value
  updateSuggestions()
  if ((event as InputEvent).data === ':') void completeEmoji(element.value, element.selectionStart)
}

const MARKS: Record<string, string> = { b: '**', i: '*', u: '__' }

const onKeydown = (event: KeyboardEvent) => {
  // Enter also ends the input of Chinese and Japanese characters.
  if (event.isComposing || event.keyCode === 229) return
  const { key } = event
  if (isListOpen.value) {
    const chosen = suggestions.value[activeIndex.value]
    if (key === 'ArrowDown' || key === 'ArrowUp') move(key === 'ArrowDown' ? 1 : -1)
    else if ((key === 'Tab' || (key === 'Enter' && !isTouchPhone.value)) && !event.shiftKey && chosen) pick(chosen)
    else if (key === 'Escape') dismiss()
    else return
    event.preventDefault()
    event.stopPropagation()
    return
  }
  const mark = MARKS[key.toLowerCase()]
  if (mark && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    event.preventDefault()
    const element = field.value!
    change(toggleMark(element.value, { start: element.selectionStart, end: element.selectionEnd }, mark))
  } else if (key === 'Enter' && !event.shiftKey && !isTouchPhone.value) {
    event.preventDefault()
    if (!event.repeat) emit('submit')
  } else if (key === 'Escape') emit('cancel')
}

watch(text, () => void nextTick(fitHeight))
watch(() => props.channelId, hide)
onMounted(() => {
  fitHeight()
  document.addEventListener('selectionchange', onSelectionChange)
})
const onSelectionChange = () => { if (document.activeElement === field.value) updateSuggestions() }
onBeforeUnmount(() => document.removeEventListener('selectionchange', onSelectionChange))

// A line can need less or more space in another width.
watch(field, (element, _, onCleanup) => {
  if (!element) return
  let width = 0
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width) return
    width = element.clientWidth
    fitHeight()
  })
  observer.observe(element)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

defineExpose({ insert, focus: () => field.value?.focus() })
</script>

<template>
  <div class="relative min-w-0 flex-1">
    <textarea
      v-bind="$attrs"
      ref="field"
      rows="1"
      :value="text"
      :placeholder="placeholder"
      :disabled="disabled"
      :aria-label="label"
      :enterkeyhint="isTouchPhone ? 'enter' : 'send'"
      aria-autocomplete="list"
      aria-haspopup="listbox"
      :aria-controls="isListOpen ? listId : undefined"
      :aria-activedescendant="isListOpen ? `${listId}-${activeIndex}` : undefined"
      class="custom-scrollbar block max-h-[40vh] w-full resize-none bg-transparent text-[14px] leading-5 text-zinc-200 caret-zinc-200 outline-hidden placeholder:text-zinc-500 phone:max-h-[30vh]"
      @input="onInput"
      @keydown="onKeydown"
      @blur="hide"
    ></textarea>
    <SuggestionList
      v-if="isListOpen"
      :id="listId"
      v-model:active="activeIndex"
      :suggestions="suggestions"
      :class="opensDown ? 'top-full mt-3' : 'bottom-full mb-4'"
      @pick="pick"
    />
    <span class="sr-only" role="status">{{ isListOpen ? `${suggestions.length} ${suggestions.length === 1 ? 'suggestion' : 'suggestions'}` : '' }}</span>
  </div>
</template>
