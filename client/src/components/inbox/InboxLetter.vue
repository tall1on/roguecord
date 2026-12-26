<script setup lang="ts">
import { Check, CheckCheck, Clock3, MoreHorizontal, Phone, PhoneMissed, Reply, Video } from 'lucide-vue-next'
import { computed, defineAsyncComponent, nextTick, ref } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { openedMenu, openMenu } from '../../ui/menus'
import { editedLetter } from '../../ui/privateMessages'
import { countReactions } from '../../utils/inboxChanges'
import { startPrivateCall } from '../../features/privateCalls'
import { callRelays, describeCall, summarizeLetter } from '../../utils/inboxRelays'
import { letterKey, type Letter } from '../../utils/inboxTypes'
import { formatDateTime } from '../../utils/timeFormat'
import MessageText from '../chat/MessageText.vue'
import InboxAvatar from './InboxAvatar.vue'

const props = defineProps<{ letter: Letter; highlighted?: boolean }>()
const emit = defineEmits<{ jump: [key: string] }>()

const LetterEditor = defineAsyncComponent(() => import('./LetterEditor.vue'))
const LetterFile = defineAsyncComponent(() => import('./LetterFile.vue'))
const MessageReactionChip = defineAsyncComponent(() => import('../chat/MessageReactionChip.vue'))

const { me, inbox, nameOf } = useInboxPeople()
const key = computed(() => letterKey(props.letter))
const own = computed(() => props.letter.sender === me.value)
const author = computed(() => nameOf(props.letter.sender, props.letter))
const group = computed(() => props.letter.members.length > 2)
const rendered = computed(() => {
  const found = inbox.texts.get(key.value)
  return found?.text === props.letter.text ? found : null
})
const reactions = computed(() => countReactions(props.letter).map(({ emoji, people }) => ({
  emoji, count: people.length, reacted_by_current_user: people.includes(me.value), names: people.map((person) => nameOf(person, props.letter)).join(', ')
})))
const original = computed(() => {
  const { reply } = props.letter
  if (!reply) return null
  const letter = inbox.find(reply)
  // A quote cannot bring something from another conversation here.
  const known = letter && letter.members.join() === props.letter.members.join() ? letter : undefined
  return {
    key: known && letterKey(known), author: nameOf(reply.sender, known ?? props.letter),
    text: known ? summarizeLetter(known, known.sender === me.value, inbox.texts.get(letterKey(known))?.plain) : 'This message is not on this device'
  }
})

const waiting = (state: string) => state === 'Pending' || state === 'Waiting for a secure device'
const failed = (state: string) => !waiting(state) && !['Accepted', 'Delivered', 'Read'].includes(state)
const deliveries = computed(() => props.letter.deleted ? [] : Object.entries(props.letter.delivery).map(([peer, { state }]) => ({
  peer, state, failed: failed(state), icon: waiting(state) ? Clock3 : state === 'Accepted' ? Check : CheckCheck,
  label: state === 'Accepted' ? 'Accepted by Roguecord' : state
})))
const callIcon = computed(() => {
  const { call } = props.letter
  return call?.outcome === 'missed' || call?.outcome === 'busy' ? PhoneMissed : call?.video ? Video : Phone
})
const canCallBack = computed(() => !own.value && ['missed', 'busy', 'declined', 'failed'].includes(props.letter.call?.outcome ?? '')
  && !inbox.isBlocked(props.letter.sender) && callRelays(inbox.relays, props.letter.sender).length > 0)

const menuButton = ref<HTMLButtonElement>()
const openLetterMenu = (event: MouseEvent) => {
  // Links and pictures keep the menu of the browser.
  if (!props.letter.deleted && !(event.target as Element).closest('textarea, a[href^="http"]')) openMenu(event, 'letter', { letter: props.letter })
}
const openFromButton = (event: MouseEvent) => {
  const { left, bottom } = menuButton.value!.getBoundingClientRect()
  openMenu(new MouseEvent('contextmenu', { clientX: left, clientY: bottom }), 'letter', { letter: props.letter })
  if (event.detail === 0 && openedMenu.value) void nextTick(() => document.querySelector<HTMLElement>('[role="menu"] button')?.focus())
}
const react = (emoji: string) => inbox.submit({ type: 'react', key: key.value, emoji })
</script>

<template>
  <article :data-letter="key" class="group long-press-menu relative flex gap-3 px-4 py-2 transition-colors sm:px-6" :class="highlighted ? 'bg-indigo-500/20' : 'hover:bg-white/[0.025]'" @contextmenu="openLetterMenu">
    <InboxAvatar :name="author" :own="own" />
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-baseline gap-x-2">
        <strong class="truncate" :class="{ 'text-indigo-300': !own }">{{ author }}</strong>
        <time class="text-[11px] text-zinc-500">{{ formatDateTime(new Date(letter.time)) }}</time>
        <span v-if="letter.edited" class="text-[11px] text-zinc-500" :title="formatDateTime(new Date(letter.edited.time))">(edited)</span>
      </div>
      <button v-if="original" type="button" class="my-1 flex max-w-full items-center gap-2 rounded-md border-l-2 border-indigo-400/60 bg-white/[0.03] px-2 py-1 text-left text-xs text-zinc-400 enabled:hover:text-white" :disabled="!original.key" @click="original.key && emit('jump', original.key)">
        <Reply class="h-3.5 w-3.5 shrink-0" /><strong class="shrink-0">{{ original.author }}</strong><span class="truncate">{{ original.text }}</span>
      </button>

      <p v-if="letter.deleted" class="text-sm italic text-zinc-500">This message was deleted.</p>
      <p v-else-if="letter.call" class="my-1 flex w-fit items-center gap-2 rounded-lg border border-white/10 bg-zinc-950/50 px-3 py-2 text-sm text-zinc-200">
        <component :is="callIcon" class="h-4 w-4 shrink-0" :class="callIcon === PhoneMissed ? 'text-red-300' : 'text-indigo-300'" />{{ describeCall(letter, own) }}
        <button v-if="canCallBack" type="button" class="ml-2 font-medium text-indigo-300 hover:text-white" @click="startPrivateCall(letter.sender, letter.call.video)">Call back</button>
      </p>
      <LetterEditor v-else-if="editedLetter === key" :letter="letter" />
      <template v-else>
        <MessageText v-if="letter.text && rendered" class="break-words text-[15px] leading-6 text-zinc-200" :html="rendered.html" />
        <p v-else-if="letter.text" class="whitespace-pre-wrap break-words text-[15px] leading-6 text-zinc-200">{{ letter.text }}</p>
      </template>
      <LetterFile v-if="letter.file" :key="letter.file.hash" :letter="letter" />
      <img v-else-if="letter.image" :src="letter.image" alt="Attached image" class="my-1 max-h-80 max-w-full rounded-lg" />

      <div v-if="reactions.length" class="mt-1.5 flex flex-wrap gap-2">
        <span v-for="reaction in reactions" :key="reaction.emoji" :title="reaction.names"><MessageReactionChip :reaction="reaction" @toggle="react" /></span>
      </div>
      <div v-if="deliveries.length" class="flex flex-wrap gap-x-3 gap-y-1">
        <span v-for="delivery in deliveries" :key="delivery.peer" class="flex items-center gap-1 break-all text-[11px]" :class="delivery.state === 'Read' ? 'text-indigo-300' : delivery.failed ? 'text-red-300' : 'text-zinc-400'">
          <component :is="delivery.icon" v-if="!delivery.failed" :size="13" />
          <span v-if="group">{{ nameOf(delivery.peer, letter) }}:</span>{{ delivery.label }}
          <button v-if="delivery.failed" type="button" class="underline" @click="inbox.submit({ type: 'retry', id: letter.id, peer: delivery.peer })">Retry</button>
        </span>
      </div>
    </div>
    <button
      v-if="!letter.deleted"
      ref="menuButton"
      type="button"
      class="absolute right-3 top-1 grid h-7 w-7 place-items-center rounded-md border border-white/10 bg-zinc-900 text-zinc-400 opacity-0 shadow-xs transition-opacity hover:text-white focus-visible:opacity-100 group-hover:opacity-100 touch:hidden"
      :aria-label="`Actions for the message from ${author}`"
      aria-haspopup="menu"
      @click="openFromButton"
    ><MoreHorizontal class="h-4 w-4" /></button>
  </article>
</template>
