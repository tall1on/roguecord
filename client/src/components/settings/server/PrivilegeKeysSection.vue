<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText, getProblemLabel, getUsesLabel, type PrivilegeKey } from '../../../utils/accessTypes'
import { formatDateTime } from '../../../utils/timeFormat'
import UseLimitFields from '../../access/UseLimitFields.vue'
import CopyField from '../../common/CopyField.vue'

const chatStore = useChatStore()
const roles = computed(() => chatStore.getAssignableRoles())
const keys = ref<PrivilegeKey[]>([])
const loaded = ref(false)
const error = ref('')
const roleId = ref('')
const note = ref('')
const expiresIn = ref<number | null>(7 * 24 * 60 * 60)
const maxUses = ref<number | null>(1)
const creating = ref(false)
const secret = ref('')

const roleName = (id: string) => chatStore.serverRoles.find((role) => role.id === id)?.name ?? 'Deleted role'

onMounted(async () => {
  try {
    keys.value = await chatStore.request('get_privilege_keys', {}, (message) => message.type === 'privilege_keys_list' ? message.payload.keys as PrivilegeKey[] : null)
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    loaded.value = true
  }
})

const create = async () => {
  if (!roleId.value || creating.value) return
  creating.value = true
  error.value = secret.value = ''
  try {
    const payload = { role_id: roleId.value, note: note.value, expires_in: expiresIn.value, max_uses: maxUses.value }
    const created = await chatStore.request('create_privilege_key', payload, (message) => message.type === 'privilege_key_created' ? message.payload as { secret: string; key: PrivilegeKey } : null)
    secret.value = created.secret
    keys.value = [created.key, ...keys.value]
    note.value = ''
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    creating.value = false
  }
}

const remove = async (key: PrivilegeKey) => {
  if (!confirm('Delete this key? Members who used it keep their role.')) return
  error.value = ''
  try {
    await chatStore.request('delete_privilege_key', { id: key.id }, (message) => message.type === 'privilege_key_deleted' && message.payload.id === key.id ? true : null)
    keys.value = keys.value.filter(({ id }) => id !== key.id)
  } catch (reason) {
    error.value = errorText(reason)
  }
}
</script>

<template>
  <div class="max-w-3xl space-y-6 pb-6">
    <p class="text-sm text-zinc-400">A key gives its role to the member who enters it under Settings, Server Tools.</p>

    <form v-if="roles.length" class="space-y-4 rounded-xl border border-white/5 bg-zinc-900/60 p-4" @submit.prevent="create">
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block text-xs font-bold uppercase tracking-wider text-zinc-400">Role
          <select v-model="roleId" required class="mt-2 w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium normal-case tracking-normal text-white outline-hidden focus:ring-1 focus:ring-indigo-500">
            <option value="" disabled class="bg-zinc-900">Choose a role</option>
            <option v-for="role in roles" :key="role.id" :value="role.id" class="bg-zinc-900">{{ role.name }}</option>
          </select>
        </label>
        <label class="block text-xs font-bold uppercase tracking-wider text-zinc-400">Note (optional)
          <input v-model="note" type="text" maxlength="100" placeholder="Who is it for?" class="mt-2 w-full rounded-lg border border-white/5 bg-zinc-900 p-2.5 text-sm font-medium normal-case tracking-normal text-white outline-hidden placeholder:text-zinc-600 focus:ring-1 focus:ring-indigo-500" />
        </label>
      </div>
      <UseLimitFields v-model:expires-in="expiresIn" v-model:max-uses="maxUses" />
      <button type="submit" class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors enabled:hover:bg-indigo-500 disabled:opacity-60" :disabled="!roleId || creating">Create key</button>
    </form>
    <p v-else class="text-sm text-zinc-500">There is no role below yours that you can give to members.</p>

    <div v-if="secret" class="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4">
      <CopyField label="New privilege key" :value="secret" />
      <p class="mt-2 text-sm text-emerald-300">Copy it now. It is only shown this once.</p>
    </div>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>

    <p v-if="!loaded" class="text-sm text-zinc-500">Loading keys...</p>
    <p v-else-if="!keys.length && !error" class="text-sm text-zinc-500">There are no privilege keys.</p>
    <ul class="space-y-2">
      <li v-for="key in keys" :key="key.id" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-white/5 bg-zinc-900 p-3">
        <div class="min-w-0 flex-1 basis-52">
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <span class="font-medium text-white">{{ roleName(key.role_id) }}</span>
            <span class="font-mono text-xs text-zinc-400">RK-{{ key.id }}-…</span>
            <span v-if="key.problem" class="rounded bg-amber-400/10 px-1.5 py-0.5 text-xs text-amber-300">{{ getProblemLabel(key.problem) }}</span>
          </div>
          <p v-if="key.note" class="mt-1 break-words text-sm text-zinc-300">{{ key.note }}</p>
          <p class="mt-1 text-xs text-zinc-400">{{ getUsesLabel(key) }} · {{ key.expires_at ? `until ${formatDateTime(new Date(key.expires_at))}` : 'never expires' }} · by {{ key.creator_name ?? 'a former member' }}</p>
        </div>
        <button type="button" class="rounded-lg px-3 py-1.5 text-sm font-medium text-red-400 hover:bg-red-400/10" @click="remove(key)">Delete</button>
      </li>
    </ul>
  </div>
</template>
