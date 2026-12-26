<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '../../stores/chat'
import { errorText } from '../../utils/accessTypes'
import { createInviteLink } from '../../utils/inviteLink'
import { isSameAddress, loadServerCard, showAddress, type ServerCard, type WornTag } from '../../utils/serverTags'
import ServerTag from '../common/ServerTag.vue'
import DialogFrame from '../ui/DialogFrame.vue'

/** The server behind a tag, in its own words, with the way in. */
const props = defineProps<{ tag: WornTag }>()
const emit = defineEmits<{ close: [] }>()
const chat = useChatStore()
const route = useRoute()
const router = useRouter()

const address = props.tag.address ?? chat.savedConnections.find(({ id }) => id === chat.activeConnectionId)?.address ?? ''
const card = shallowRef<ServerCard | null>(null)
const error = ref('')
const loading = ref(false)
const joining = ref(false)
const iconFailed = ref(false)
const connection = computed(() => chat.savedConnections.find((entry) => isSameAddress(entry.address, address)))
const isOpen = computed(() => !!connection.value && connection.value.id === chat.activeConnectionId)
/** Whoever wears a tag says where it leads. The server itself can say something else. */
const differs = computed(() => !!card.value && (card.value.id !== props.tag.serverId || card.value.tag.text !== props.tag.text))
const way = computed(() => {
  if (!card.value || connection.value || card.value.invite) return ''
  return card.value.join === 'password' ? 'New members need the password of this server.' : card.value.join === 'invite' ? 'New members need an invite.' : ''
})
const count = (amount: number) => amount.toLocaleString()

const load = async () => {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    card.value = await loadServerCard(address)
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    loading.value = false
  }
}
onMounted(load)

const enter = async () => {
  if (joining.value || isOpen.value || (!card.value && !connection.value)) return
  if (connection.value) chat.connect(connection.value.address)
  else {
    joining.value = true
    const added = await chat.addServerConnection(card.value?.invite ? createInviteLink(address, card.value.invite) : address)
    joining.value = false
    if (!added) {
      error.value = chat.lastError ?? 'This server cannot be reached at the moment.'
      return
    }
  }
  if (route.name !== 'home') void router.push({ name: 'home' })
  emit('close')
}
</script>

<template>
  <DialogFrame :title="card?.name ?? connection?.name ?? showAddress(address)" @close="emit('close')">
    <div class="space-y-4">
      <div class="flex items-center gap-4">
        <div class="grid size-16 shrink-0 place-items-center overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 text-2xl font-bold text-zinc-300">
          <img v-if="card?.icon && !iconFailed" :src="card.icon" alt="" referrerpolicy="no-referrer" class="size-full object-cover" @error="iconFailed = true" />
          <span v-else aria-hidden="true">{{ (card?.name ?? tag.text).charAt(0).toUpperCase() }}</span>
        </div>
        <div class="min-w-0 space-y-1.5">
          <ServerTag :tag="card?.tag ?? tag" plain />
          <p v-if="card" class="flex flex-wrap gap-x-3 text-sm text-zinc-400">
            <span class="flex items-center gap-1.5"><span class="size-2 rounded-full bg-emerald-500" aria-hidden="true"></span>{{ count(card.online) }} online</span>
            <span>{{ count(card.members) }} {{ card.members === 1 ? 'member' : 'members' }}</span>
          </p>
          <p v-else-if="loading" role="status" class="text-sm text-zinc-400">Asking the server...</p>
        </div>
      </div>
      <p v-if="card?.description" class="whitespace-pre-line break-words text-sm text-zinc-300">{{ card.description }}</p>
      <dl class="rounded-lg border border-white/5 bg-zinc-900 p-3">
        <dt class="text-xs font-bold uppercase tracking-wider text-zinc-400">Address</dt>
        <dd class="mt-1 break-all font-mono text-sm text-white">{{ showAddress(address) }}</dd>
      </dl>
      <p v-if="differs" class="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200">This server has changed since the tag was chosen, or the tag leads somewhere else than it says.</p>
      <p v-if="way" class="text-sm text-zinc-400">{{ way }}</p>
      <p v-if="card && !connection" class="text-xs text-zinc-500">Only join servers you trust: they see your name, your picture and your IP address.</p>
      <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
    </div>
    <template #actions>
      <button type="button" class="min-h-10 px-3 text-sm font-medium text-zinc-400 transition-colors hover:text-white touch:min-h-11" @click="emit('close')">Close</button>
      <button v-if="error && !card" type="button" class="min-h-10 rounded-lg bg-zinc-800 px-5 text-sm font-medium text-white transition-colors enabled:hover:bg-zinc-700 disabled:opacity-60 touch:min-h-11" :disabled="loading" @click="load">Try again</button>
      <button v-if="card || connection" type="button" class="min-h-10 rounded-lg bg-indigo-600 px-5 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60 touch:min-h-11" :disabled="isOpen || joining" @click="enter">{{ isOpen ? 'You are here' : connection ? 'Open' : joining ? 'Joining...' : 'Join' }}</button>
    </template>
  </DialogFrame>
</template>
