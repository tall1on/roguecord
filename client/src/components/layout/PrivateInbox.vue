<script setup lang="ts">
import { AtSign, LockKeyhole, Phone, Trash2, Users, Video } from 'lucide-vue-next'
import { computed, nextTick, ref, watch } from 'vue'
import { useInboxPeople } from '../../composables/useInboxPeople'
import { usePhonePane } from '../../composables/usePhonePane'
import { startPrivateCall } from '../../features/privateCalls'
import { callRelays } from '../../utils/inboxRelays'
import InboxConversation from '../inbox/InboxConversation.vue'
import InboxParticipants from '../inbox/InboxParticipants.vue'
import InboxPeople from '../inbox/InboxPeople.vue'
import InboxThreadList from '../inbox/InboxThreadList.vue'
import ChannelListSidebar from './ChannelListSidebar.vue'
import PhoneBackButton from './PhoneBackButton.vue'

defineEmits<{ 'open-settings': [] }>()
const { me, inbox, titleOf } = useInboxPeople()
const { isPhone: narrow, contentOpen, openContent, closeContent } = usePhonePane()
const showList = computed(() => !contentOpen.value)
const showMembers = ref(false)
const conversation = ref<InstanceType<typeof InboxConversation>>()
const roster = computed(() => inbox.activeThread ? inbox.activeThread.split(':') : [])
const group = computed(() => roster.value.length > 2)
const latest = computed(() => inbox.threads.get(inbox.activeThread)?.items.at(-1))
const heading = computed(() => titleOf(roster.value, latest.value))

/** The other person, if they can be called right now. */
const callee = computed(() => {
  const others = roster.value.filter((id) => id !== me.value)
  return others.length === 1 && !inbox.isBlocked(others[0]!) && callRelays(inbox.relays, others[0]!).length ? others[0]! : ''
})

const showsMembersFor = (thread: string) => thread.split(':').length > 2 && window.innerWidth >= 1100
const selectThread = (thread: string) => {
  inbox.activeThread = thread
  openContent()
  if (thread && !narrow.value) void nextTick(() => conversation.value?.focus())
}
const deleteThread = () => {
  if (!window.confirm(`Delete the conversation with ${heading.value} from this device? This clears local messages, files, unsent messages and drafts. Other devices are not affected.`)) return
  inbox.submit({ type: 'deleteThread', key: inbox.activeThread })
}
// Also when it was opened from somewhere else.
watch(() => inbox.activeThread, (thread) => { showMembers.value = showsMembersFor(thread) }, { immediate: true })
watch(narrow, (phone) => {
  if (!phone) return
  showMembers.value = false
  if (inbox.activeThread) openContent({ replace: true })
})
watch(me, () => {
  inbox.activeThread = ''
  closeContent()
})
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 text-sm text-zinc-100">
    <ChannelListSidebar v-if="!narrow || showList" :phone-layout="narrow" :can-open-server-settings="false" :can-manage-channels="false" @open-admin="$emit('open-settings')">
      <InboxThreadList :show-error="narrow" @select="selectThread" />
    </ChannelListSidebar>

    <main v-if="!showList" class="flex min-w-0 flex-1 flex-col border-l border-white/5 bg-zinc-900 phone:border-l-0 phone:pb-[env(safe-area-inset-bottom,0px)]">
      <header class="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/5 px-3 shadow-xs sm:px-5 phone:gap-1">
        <PhoneBackButton label="Back to messages" />
        <component :is="group || !inbox.activeThread ? Users : AtSign" class="shrink-0 text-zinc-400" :size="19" />
        <h2 class="truncate text-base font-bold">{{ heading || 'People' }}</h2>
        <div class="flex-1" />
        <span class="hidden items-center gap-1.5 text-xs text-zinc-400 md:flex"><LockKeyhole :size="13" class="text-indigo-300" /> End-to-end encrypted</span>
        <template v-if="callee">
          <button type="button" class="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white phone:p-3" title="Call" aria-label="Call" @click="startPrivateCall(callee)"><Phone :size="19" /></button>
          <button type="button" class="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-white phone:p-3" title="Video call" aria-label="Video call" @click="startPrivateCall(callee, true)"><Video :size="19" /></button>
        </template>
        <button v-if="inbox.activeThread" type="button" class="rounded-lg p-2 hover:bg-white/5 phone:p-3" :class="showMembers ? 'text-indigo-300' : 'text-zinc-400'" title="Participants and safety numbers" aria-label="Participants and safety numbers" :aria-expanded="showMembers" @click="showMembers = !showMembers"><Users :size="19" /></button>
        <button v-if="latest" type="button" class="rounded-lg p-2 text-zinc-400 hover:bg-red-500/10 hover:text-red-400 phone:p-3" title="Delete conversation on this device" aria-label="Delete conversation on this device" @click="deleteThread"><Trash2 :size="19" /></button>
      </header>
      <p v-if="inbox.error" role="alert" class="bg-red-500/10 px-4 py-2 text-red-300">{{ inbox.error }}</p>

      <InboxPeople v-if="!inbox.activeThread" @start="selectThread" />
      <div v-else class="flex min-h-0 flex-1">
        <InboxConversation v-show="!narrow || !showMembers" ref="conversation" :thread="inbox.activeThread" :title="heading" :shown="!narrow || !showMembers" />
        <InboxParticipants v-if="showMembers" :thread="inbox.activeThread" :latest="latest" :class="narrow ? 'flex-1' : 'w-60 shrink-0'" />
      </div>
    </main>
  </div>
</template>
