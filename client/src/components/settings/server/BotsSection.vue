<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useChatStore, type User } from '../../../stores/chat'
import { onServerEvent } from '../../../stores/serverEvents'
import { errorText } from '../../../utils/accessTypes'
import { formatDateTime } from '../../../utils/timeFormat'
import AppAvatar from '../../common/AppAvatar.vue'
import CopyField from '../../common/CopyField.vue'
import NewSecret from '../integrations/NewSecret.vue'
import ProfileForm, { type IntegrationProfile } from '../integrations/ProfileForm.vue'

type Bot = { id: string; user: User; owner_name: string | null; created_at: number; last_used_at: number | null; online: boolean; commands: number }

const chat = useChatStore()
const bots = ref<Bot[]>([])
const limit = ref(0)
const loaded = ref(false)
const error = ref('')
const editedId = ref<string | null>(null)
const secret = ref<{ id: string; name: string; token: string } | null>(null)
const roleIds = ref<string[]>([])
const roles = computed(() => chat.currentUserHasPermission('manage_roles') ? chat.getAssignableRoles() : [])

const claudeCommand = computed(() => `claude mcp add --transport http roguecord ${chat.getServerUrl()}/api/mcp --header "Authorization: Bearer ${secret.value?.token}"`)

const read = (bot: Bot): Bot => ({ ...bot, user: chat.normalizeUser(bot.user) })
const nameOf = ({ user }: Bot) => user.account_name || user.username
const isOnline = ({ id }: Bot) => chat.onlineUserIds.has(id)
const rolesOf = ({ id, user }: Bot) => {
  const ids = chat.users.find((entry) => entry.id === id)?.role_ids ?? user.role_ids ?? []
  return chat.serverRoles.filter((role) => ids.includes(role.id)).map(({ name }) => name).join(', ')
}
const canChange = ({ user }: Bot) => chat.canManageTargetUser(chat.users.find(({ id }) => id === user.id) ?? user, 'manage_bots')

const load = async () => {
  try {
    const answer = await chat.request('get_bots', {}, ({ type, payload }) => type === 'bots_list' ? payload as { bots: Bot[]; limit: number } : null)
    bots.value = answer.bots.map(read)
    limit.value = answer.limit
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    loaded.value = true
  }
}
onMounted(load)

// A bot that signs in needs a moment to say which commands it has.
let timer = 0
watch(() => bots.value.filter(isOnline).map(({ id }) => id).join(), () => {
  window.clearTimeout(timer)
  timer = window.setTimeout(load, 1000)
})
onUnmounted(() => window.clearTimeout(timer))

// Whoever kicks a bot removes it too.
onUnmounted(onServerEvent('member_removed', ({ userId }) => { bots.value = bots.value.filter(({ id }) => id !== userId) }))

const create = async (profile: IntegrationProfile) => {
  const answer = await chat.request('create_bot', { ...profile, role_ids: roleIds.value }, ({ type, payload }) =>
    type === 'bot_created' ? payload as { bot: Bot; token: string } : null)
  const bot = read(answer.bot)
  bots.value = [...bots.value, bot]
  secret.value = { id: bot.id, name: nameOf(bot), token: answer.token }
  roleIds.value = []
}

const update = async (id: string, profile: IntegrationProfile) => {
  const changed = await chat.request('update_bot', { bot_id: id, ...profile }, ({ type, payload }) =>
    type === 'bot_updated' && payload.bot.id === id ? read(payload.bot) : null)
  bots.value = bots.value.map((bot) => bot.id === id ? { ...changed, commands: bot.commands } : bot)
  editedId.value = null
}

const attempt = async (run: () => Promise<void>) => {
  error.value = ''
  try {
    await run()
  } catch (reason) {
    error.value = errorText(reason)
  }
}

const resetToken = (bot: Bot) => attempt(async () => {
  if (!confirm(`Make a new token for ${nameOf(bot)}? It is signed out, and the old token stops working.`)) return
  const token = await chat.request('reset_bot_token', { bot_id: bot.id }, ({ type, payload }) =>
    type === 'bot_token' && payload.bot_id === bot.id ? payload.token as string : null)
  secret.value = { id: bot.id, name: nameOf(bot), token }
})

const remove = (bot: Bot) => attempt(async () => {
  if (!confirm(`Delete the bot ${nameOf(bot)}? Its token and commands stop working. Its messages stay.`)) return
  await chat.request('delete_bot', { bot_id: bot.id }, ({ type, payload }) => type === 'bot_deleted' && payload.bot_id === bot.id ? true : null)
  bots.value = bots.value.filter(({ id }) => id !== bot.id)
  if (secret.value?.id === bot.id) secret.value = null
})
</script>

<template>
  <div class="max-w-3xl space-y-6 pb-6">
    <p class="text-sm text-zinc-400">A bot is a program that signs in with a token and uses this server like a member. It can do what its roles allow, and add commands that start with /. AI assistants can use one too, see the page AI Assistants.</p>

    <ProfileForm v-if="loaded && bots.length < limit" label="New bot" action="Create bot" :max-length="32" placeholder="Name" :save="create">
      <fieldset v-if="roles.length">
        <legend class="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Roles (optional)</legend>
        <div class="flex flex-wrap gap-2">
          <label v-for="role in roles" :key="role.id" class="flex cursor-pointer items-center gap-2 rounded-lg border border-white/5 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-200 touch:min-h-11">
            <input v-model="roleIds" type="checkbox" :value="role.id" class="h-4 w-4 accent-indigo-500" />
            <span class="h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: role.color || '#71717a' }"></span>{{ role.name }}
          </label>
        </div>
      </fieldset>
    </ProfileForm>

    <NewSecret v-if="secret" :key="secret.token" :label="`Token of ${secret.name}`" :value="secret.token">
      Whoever has it can use the bot. Keep it out of code that others can read.
    </NewSecret>
    <CopyField v-if="secret" :key="claudeCommand" label="Or connect Claude Code as this bot" :value="claudeCommand" />
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>

    <p v-if="!loaded" class="text-sm text-zinc-500">Loading bots...</p>
    <p v-else-if="!bots.length && !error" class="text-sm text-zinc-500">This server has no bots.</p>
    <ul class="space-y-2">
      <li v-for="bot in bots" :key="bot.id">
        <ProfileForm
          v-if="editedId === bot.id"
          label="Name"
          action="Save"
          :max-length="32"
          :current="{ name: nameOf(bot), picture: bot.user.avatar_url }"
          :save="(profile) => update(bot.id, profile)"
          @cancel="editedId = null"
        />
        <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/5 bg-zinc-900 p-3">
          <AppAvatar :src="bot.user.avatar_url" :fallback="nameOf(bot)" alt="" wrapper-class="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-sm font-bold text-indigo-200" image-class="h-full w-full rounded-full object-cover">
            <span class="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-zinc-900" :class="isOnline(bot) ? 'bg-green-500' : 'bg-zinc-600'"></span>
          </AppAvatar>
          <div class="min-w-0 flex-1 basis-40">
            <p class="truncate text-sm font-medium text-white">{{ nameOf(bot) }} <span class="font-normal text-zinc-400">{{ isOnline(bot) ? 'online' : 'offline' }}</span></p>
            <p class="mt-0.5 text-xs text-zinc-400">{{ rolesOf(bot) || 'No roles' }} · {{ bot.commands }} {{ bot.commands === 1 ? 'command' : 'commands' }} · by {{ bot.owner_name ?? 'a former member' }} · {{ bot.last_used_at ? `last used ${formatDateTime(new Date(bot.last_used_at))}` : 'never used' }}</p>
          </div>
          <div v-if="canChange(bot)" class="flex flex-wrap gap-1 text-sm font-medium">
            <button type="button" class="rounded-lg px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white touch:min-h-11" :aria-label="`Edit ${nameOf(bot)}`" @click="editedId = bot.id">Edit</button>
            <button type="button" class="rounded-lg px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white touch:min-h-11" :aria-label="`New token for ${nameOf(bot)}`" @click="resetToken(bot)">New token</button>
            <button type="button" class="rounded-lg px-3 py-1.5 text-red-400 hover:bg-red-400/10 touch:min-h-11" :aria-label="`Delete ${nameOf(bot)}`" @click="remove(bot)">Delete</button>
          </div>
        </div>
      </li>
    </ul>
    <p class="text-xs text-zinc-500">Roles can be changed later in the menu of the bot in the member list. How to write a bot is described in <code>docs/bots.md</code> of RogueCord.</p>
  </div>
</template>
