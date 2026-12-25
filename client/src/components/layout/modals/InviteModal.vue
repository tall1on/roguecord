<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText, type Invite, type JoinMode } from '../../../utils/accessTypes'
import { createInviteLink } from '../../../utils/inviteLink'
import InviteList from '../../access/InviteList.vue'
import UseLimitFields from '../../access/UseLimitFields.vue'
import CopyField from '../../common/CopyField.vue'
import DialogFrame from '../../ui/DialogFrame.vue'

const props = defineProps<{ serverName: string; serverAddress: string }>()
const emit = defineEmits<{ close: [] }>()

const chatStore = useChatStore()
const canCreate = computed(() => chatStore.currentUserHasPermission('create_invites'))
const roles = computed(() => chatStore.currentUserHasPermission('manage_roles') ? chatStore.getAssignableRoles() : [])
const expiresIn = ref<number | null>(7 * 24 * 60 * 60)
const maxUses = ref<number | null>(null)
const roleIds = ref<string[]>([])
const link = ref('')
const error = ref('')
const creating = ref(false)
const showOwn = ref(false)
const ownInvites = ref<InstanceType<typeof InviteList> | null>(null)

const mode = ref<JoinMode>('open')
const addressHint = computed(() => ({
  open: 'Everyone with this address can join.',
  password: 'New members also need the password of the server.',
  invite: 'Only for people who are members already. New ones need an invite.'
})[mode.value])

onMounted(async () => {
  // Servers from before invites do not answer. They are open.
  mode.value = await chatStore.request('get_join_settings', {}, (message) => message.type === 'join_settings' ? message.payload.mode as JoinMode : null).catch(() => 'open' as const)
})

const create = async () => {
  if (creating.value) return
  creating.value = true
  error.value = ''
  try {
    const payload = { expires_in: expiresIn.value, max_uses: maxUses.value, role_ids: roleIds.value }
    const invite = await chatStore.request('create_invite', payload, (message) => message.type === 'invite_created' ? message.payload.invite as Invite : null)
    link.value = createInviteLink(props.serverAddress, invite.code!)
    void ownInvites.value?.load()
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <DialogFrame :title="`Invite friends to ${serverName}`" description="Send them a link. They paste it into the window that adds a server." @close="emit('close')">
    <div class="space-y-5">
      <template v-if="canCreate">
        <UseLimitFields v-model:expires-in="expiresIn" v-model:max-uses="maxUses" />
        <fieldset v-if="roles.length">
          <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Roles for new members</legend>
          <div class="custom-scrollbar flex max-h-32 flex-wrap gap-2 overflow-y-auto">
            <label v-for="role in roles" :key="role.id" class="flex cursor-pointer items-center gap-2 rounded-lg border border-white/5 bg-zinc-900 px-2.5 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800">
              <input v-model="roleIds" type="checkbox" :value="role.id" class="size-4 accent-indigo-500" />{{ role.name }}
            </label>
          </div>
        </fieldset>
        <button type="button" class="w-full rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60" :disabled="creating" @click="create">{{ link ? 'Create another link' : 'Create invite link' }}</button>
        <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>
        <CopyField v-if="link" label="Invite link" :value="link" />
      </template>

      <div :class="canCreate ? 'border-t border-white/5 pt-5' : ''">
        <CopyField label="Server address" :value="serverAddress" />
        <p class="mt-2 text-xs text-zinc-500">{{ addressHint }}</p>
      </div>

      <div v-if="canCreate" class="border-t border-white/5 pt-4">
        <button type="button" class="text-sm font-medium text-indigo-300 hover:text-indigo-200" :aria-expanded="showOwn" @click="showOwn = !showOwn">{{ showOwn ? 'Hide your invites' : 'Show your invites' }}</button>
        <InviteList v-if="showOwn" ref="ownInvites" class="mt-3" only-own :address="serverAddress" />
      </div>
    </div>
    <template #actions>
      <button type="button" class="text-sm font-medium text-zinc-400 transition-colors hover:text-white phone:-mr-2 phone:p-2" @click="emit('close')">Close</button>
    </template>
  </DialogFrame>
</template>
