<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { errorText } from '../../../utils/accessTypes'
import { formatDateTime } from '../../../utils/timeFormat'
import AppAvatar from '../../common/AppAvatar.vue'
import type { ChannelSettingsTarget } from '../channelSections'
import NewSecret from '../integrations/NewSecret.vue'
import ProfileForm, { type IntegrationProfile } from '../integrations/ProfileForm.vue'

type Webhook = { id: string; name: string; avatar_url: string | null; owner_name: string | null; created_at: number; last_used_at: number | null }

const props = defineProps<{ target: ChannelSettingsTarget }>()

const chat = useChatStore()
const webhooks = ref<Webhook[]>([])
const limit = ref(0)
const loaded = ref(false)
const error = ref('')
const editedId = ref<string | null>(null)
const secret = ref<{ id: string; address: string } | null>(null)

const pictureOf = ({ avatar_url }: Webhook) => avatar_url && `${chat.getServerUrl()}${avatar_url}`
const showAddress = (id: string, token: string) => { secret.value = { id, address: `${chat.getServerUrl()}/api/webhooks/${id}/${token}` } }

onMounted(async () => {
  try {
    const answer = await chat.request('get_webhooks', { channel_id: props.target.id }, ({ type, payload }) =>
      type === 'webhooks_list' && payload.channel_id === props.target.id ? payload as { webhooks: Webhook[]; limit: number } : null)
    webhooks.value = answer.webhooks
    limit.value = answer.limit
  } catch (reason) {
    error.value = errorText(reason)
  } finally {
    loaded.value = true
  }
})

const create = async (profile: IntegrationProfile) => {
  const { webhook, token } = await chat.request('create_webhook', { channel_id: props.target.id, ...profile }, ({ type, payload }) =>
    type === 'webhook_created' && payload.webhook.channel_id === props.target.id ? payload as { webhook: Webhook; token: string } : null)
  webhooks.value = [...webhooks.value, webhook]
  showAddress(webhook.id, token)
}

const update = async (id: string, profile: IntegrationProfile) => {
  const changed = await chat.request('update_webhook', { webhook_id: id, ...profile }, ({ type, payload }) =>
    type === 'webhook_updated' && payload.webhook.id === id ? payload.webhook as Webhook : null)
  webhooks.value = webhooks.value.map((webhook) => webhook.id === id ? changed : webhook)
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

const resetToken = ({ id, name }: Webhook) => attempt(async () => {
  if (!confirm(`Make a new address for ${name}? The one in use stops working at once.`)) return
  showAddress(id, await chat.request('reset_webhook_token', { webhook_id: id }, ({ type, payload }) =>
    type === 'webhook_token' && payload.webhook_id === id ? payload.token as string : null))
})

const remove = ({ id, name }: Webhook) => attempt(async () => {
  if (!confirm(`Delete the webhook ${name}? Its messages stay.`)) return
  await chat.request('delete_webhook', { webhook_id: id }, ({ type, payload }) => type === 'webhook_deleted' && payload.webhook_id === id ? true : null)
  webhooks.value = webhooks.value.filter((webhook) => webhook.id !== id)
  if (secret.value?.id === id) secret.value = null
})
</script>

<template>
  <div class="max-w-3xl space-y-6 pb-6">
    <p class="text-sm text-zinc-400">Other programs, such as GitHub, Grafana or Uptime Kuma, can post here through a webhook. Use its address wherever they ask for a Discord webhook.</p>

    <ProfileForm v-if="loaded && webhooks.length < limit" label="New webhook" action="Create webhook" :max-length="80" placeholder="Such as Build server" :save="create" />
    <p v-else-if="loaded && limit" class="text-sm text-zinc-500">This channel has {{ limit }} webhooks, which is the most it can have.</p>

    <NewSecret v-if="secret" :key="secret.address" label="Address of the webhook" :value="secret.address">
      Whoever has it can post in this channel. For the webhooks of GitHub itself, add <code>/github</code> at the end, and for tools that only know Slack, <code>/slack</code>.
    </NewSecret>
    <p v-if="error" role="alert" class="text-sm text-red-400">{{ error }}</p>

    <p v-if="!loaded" class="text-sm text-zinc-500">Loading webhooks...</p>
    <p v-else-if="!webhooks.length && !error" class="text-sm text-zinc-500">This channel has no webhooks.</p>
    <ul class="space-y-2">
      <li v-for="webhook in webhooks" :key="webhook.id">
        <ProfileForm
          v-if="editedId === webhook.id"
          label="Name"
          action="Save"
          :max-length="80"
          :current="{ name: webhook.name, picture: pictureOf(webhook) }"
          :save="(profile) => update(webhook.id, profile)"
          @cancel="editedId = null"
        />
        <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/5 bg-zinc-900 p-3">
          <AppAvatar :src="pictureOf(webhook)" :fallback="webhook.name" alt="" wrapper-class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-sm font-bold text-indigo-200" image-class="h-full w-full rounded-full object-cover" />
          <div class="min-w-0 flex-1 basis-40">
            <p class="truncate text-sm font-medium text-white">{{ webhook.name }}</p>
            <p class="mt-0.5 text-xs text-zinc-400">by {{ webhook.owner_name ?? 'a former member' }} · {{ webhook.last_used_at ? `last used ${formatDateTime(new Date(webhook.last_used_at))}` : 'never used' }}</p>
          </div>
          <div class="flex flex-wrap gap-1 text-sm font-medium">
            <button type="button" class="rounded-lg px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white touch:min-h-11" :aria-label="`Edit ${webhook.name}`" @click="editedId = webhook.id">Edit</button>
            <button type="button" class="rounded-lg px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-white touch:min-h-11" :aria-label="`New address for ${webhook.name}`" @click="resetToken(webhook)">New address</button>
            <button type="button" class="rounded-lg px-3 py-1.5 text-red-400 hover:bg-red-400/10 touch:min-h-11" :aria-label="`Delete ${webhook.name}`" @click="remove(webhook)">Delete</button>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>
