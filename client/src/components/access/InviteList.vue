<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../stores/chat'
import { errorText, getProblemLabel, getUsesLabel, type Invite } from '../../utils/accessTypes'
import { createInviteLink } from '../../utils/inviteLink'
import { formatDateTime } from '../../utils/timeFormat'

/** The invites of this member, or of everybody for those who manage invites. */
const props = defineProps<{ onlyOwn?: boolean; address: string }>()

const chatStore = useChatStore()
const invites = ref<Invite[]>([])
const loaded = ref(false)
const error = ref('')
const copiedId = ref<string | null>(null)
const shown = computed(() => props.onlyOwn ? invites.value.filter((invite) => invite.creator_id === chatStore.currentUser?.id) : invites.value)

const load = async () => {
  try {
    invites.value = await chatStore.request('get_invites', {}, (message) => message.type === 'invites_list' ? message.payload.invites as Invite[] : null)
    error.value = ''
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    loaded.value = true
  }
}

const revoke = async (invite: Invite) => {
  if (!confirm('Revoke this invite? Nobody can join with it any more.')) return
  try {
    await chatStore.request('revoke_invite', { id: invite.id }, (message) => message.type === 'invite_revoked' && message.payload.id === invite.id ? true : null)
    error.value = ''
    invites.value = invites.value.filter(({ id }) => id !== invite.id)
  } catch (reason) {
    error.value = errorText(reason)
    await load()
  }
}

const copy = async (invite: Invite) => {
  try {
    await navigator.clipboard.writeText(createInviteLink(props.address, invite.code!))
    copiedId.value = invite.id
  } catch {
    error.value = 'Could not copy the link'
  }
}

const roleNames = (invite: Invite) => invite.role_ids.map((id) => chatStore.serverRoles.find((role) => role.id === id)?.name ?? 'Deleted role').join(', ')

onMounted(load)
defineExpose({ load })
</script>

<template>
  <div>
    <p v-if="error" role="alert" class="mb-3 text-sm text-red-400">{{ error }}</p>
    <p v-if="!loaded" class="text-sm text-zinc-500">Loading invites...</p>
    <p v-else-if="!shown.length && !error" class="text-sm text-zinc-500">There are no invites.</p>
    <ul class="space-y-2">
      <li v-for="invite in shown" :key="invite.id" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-white/5 bg-zinc-900 p-3">
        <div class="min-w-0 flex-1 basis-52">
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span class="font-mono font-medium text-white">{{ invite.code ?? `${invite.code_start}…` }}</span>
            <span v-if="invite.problem" class="rounded bg-amber-400/10 px-1.5 py-0.5 text-xs text-amber-300">{{ getProblemLabel(invite.problem) }}</span>
          </div>
          <p class="mt-1 text-xs text-zinc-400">
            {{ getUsesLabel(invite) }} · {{ invite.expires_at ? `until ${formatDateTime(new Date(invite.expires_at))}` : 'never expires' }}
            <template v-if="!onlyOwn"> · by {{ invite.creator_name ?? 'a former member' }}</template>
          </p>
          <p v-if="invite.role_ids.length" class="mt-1 text-xs text-zinc-400">Roles: {{ roleNames(invite) }}</p>
        </div>
        <div class="flex gap-2">
          <button v-if="invite.code && !invite.problem" type="button" class="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-200 hover:bg-zinc-700 hover:text-white" @click="copy(invite)">{{ copiedId === invite.id ? 'Copied' : 'Copy link' }}</button>
          <button type="button" class="rounded-lg px-3 py-1.5 text-sm font-medium text-red-400 hover:bg-red-400/10" @click="revoke(invite)">Revoke</button>
        </div>
      </li>
    </ul>
  </div>
</template>
