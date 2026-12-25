<script setup lang="ts">
import { computed } from 'vue'
import { useChatStore } from '../../../stores/chat'
import { useServerSettingsForm } from './serverSettingsForm'

const chatStore = useChatStore()
const { form, storageLocked, s3TestState, s3TestMessage, testStorage } = useServerSettingsForm()
const storageSettings = computed(() => chatStore.serverStorageSettings)
const storageStatusLabel = computed(() => {
  if (form.value.storage.status === 's3') {
    return storageSettings.value.s3.provider === 'cloudflare_r2' ? 'Cloudflare R2 enabled' : 'Generic S3 enabled'
  }

  return 'data-dir enabled'
})

const isS3Selected = computed(() => form.value.storage.storageType === 's3')
const isCloudflareR2Selected = computed(() => isS3Selected.value && form.value.storage.provider === 'cloudflare_r2')
const migration = computed(() => storageSettings.value.migration)
const migrationVisible = computed(() => migration.value.status === 'running' || migration.value.status === 'failed')

const migrationProgressPercent = computed(() => {
  if (migration.value.total <= 0) {
    return 0
  }

  return Math.min(100, Math.max(0, Math.round((migration.value.done / migration.value.total) * 100)))
})

const migrationStatusLabel = computed(() => {
  if (migration.value.status === 'running') {
    return 'Migration in progress'
  }

  if (migration.value.status === 'failed') {
    return 'Migration failed'
  }

  return 'Migration idle'
})

const migrationStatusTone = computed(() => {
  if (migration.value.status === 'failed') {
    return 'border-rose-400/20 bg-rose-400/10'
  }

  return 'border-amber-400/20 bg-amber-400/10'
})

const migrationTargetLabel = computed(() => {
  if (migration.value.target === 's3') {
    return storageSettings.value.s3.provider === 'cloudflare_r2' ? 'Cloudflare R2' : 'S3-compatible storage'
  }

  if (migration.value.target === 'data_dir') {
    return 'data-dir'
  }

  return 'Unknown'
})

const storageLockMessage = computed(() => {
  if (storageSettings.value.migration.status === 'running') {
    return 'Storage mode is switching. Save is disabled until the migration finishes.'
  }

  if (storageLocked.value) {
    return 'Storage change is being applied. Wait for migration status before saving again.'
  }

  return null
})
</script>

<template>
  <div class="space-y-6 max-w-3xl">
    <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
      <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Current storage mode</p>
      <p class="mt-1 text-sm" :class="form.storage.status === 's3' ? 'text-emerald-300' : 'text-zinc-200'">
        {{ storageStatusLabel }}
      </p>
      <p class="mt-1 text-xs text-zinc-500">
        Default is data-dir. External storage is only activated after the configuration has been validated successfully.
      </p>
      <p v-if="form.storage.lastError" class="mt-2 text-xs text-rose-300">
        Last storage error: {{ form.storage.lastError }}
      </p>
    </div>

    <div
      v-if="migrationVisible"
      class="rounded-xl border p-5 shadow-xs"
      :class="migrationStatusTone"
    >
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
          <div>
            <p class="text-xs font-bold uppercase tracking-wider text-zinc-300">Storage migration</p>
            <p class="mt-1 text-sm font-semibold text-white">{{ migrationStatusLabel }}</p>
            <p class="mt-1 text-xs text-zinc-300/80">
              Target provider: <span class="font-semibold text-white">{{ migrationTargetLabel }}</span>
            </p>
          </div>
          <span class="inline-flex items-center rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-white/90">
            {{ migration.status }}
          </span>
        </div>

        <div v-if="migration.total > 0" class="space-y-2">
          <div class="h-2 w-full overflow-hidden rounded-full border border-white/5 bg-zinc-950/80">
            <div
              class="h-full rounded-full transition-all duration-300"
              :class="migration.status === 'failed' ? 'bg-rose-400' : 'bg-indigo-500'"
              :style="{ width: `${migrationProgressPercent}%` }"
            />
          </div>
          <div class="flex items-center justify-between text-xs text-zinc-300/80">
            <span>{{ migration.done }} / {{ migration.total }} processed</span>
            <span>{{ migrationProgressPercent }}%</span>
          </div>
        </div>

        <div v-else class="flex items-center gap-3 rounded-lg bg-zinc-950/50 px-3 py-2 text-xs text-zinc-200">
          <span
            v-if="migration.status === 'running'"
            class="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-indigo-400"
          />
          <span>{{ migration.status === 'running' ? 'Preparing migration progress…' : 'Migration stopped before progress totals were available.' }}</span>
        </div>

        <p v-if="migration.message" class="text-xs text-zinc-100/90">
          {{ migration.message }}
        </p>
        <p v-if="migration.status === 'running'" class="text-xs text-zinc-300/80">
          The storage provider switch is still being applied. Keep using the current status above until migration finishes.
        </p>
      </div>
    </div>

    <div class="flex items-center justify-between max-sm:flex-col max-sm:items-stretch max-sm:gap-3 bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs">
      <div>
        <p class="text-sm font-semibold text-white">Storage type</p>
        <p class="text-xs text-zinc-500">Choose whether new uploads stay on the local data directory or use an S3-compatible provider.</p>
      </div>
      <div class="relative w-full max-w-xs max-sm:max-w-none">
        <select
          v-model="form.storage.storageType"
          class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
          :disabled="storageLocked"
        >
          <option value="data_dir">Local data directory</option>
          <option value="s3">S3-compatible storage</option>
        </select>
        <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
          <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
        </div>
      </div>
    </div>

    <div v-show="isS3Selected" class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Provider</label>
        <div class="relative">
          <select
            v-model="form.storage.provider"
            class="w-full bg-zinc-950 text-sm font-medium text-white rounded-lg px-3 py-2.5 border border-white/10 appearance-none focus:outline-hidden focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50 transition-all"
            :disabled="storageLocked"
          >
            <option value="generic_s3">Generic S3-compatible</option>
            <option value="cloudflare_r2">Cloudflare R2</option>
          </select>
          <div class="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-zinc-400">
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
          </div>
        </div>
      </div>

      <div class="rounded-lg border border-white/5 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-400">
        {{ isCloudflareR2Selected ? 'Cloudflare R2 uses a single URL to derive endpoint, region, and bucket.' : 'Generic S3 keeps the previous endpoint, region, and bucket-based workflow.' }}
      </div>

      <div v-if="!isCloudflareR2Selected">
        <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Generic S3 help</p>
        <p class="mt-1 text-xs text-zinc-500">
          Existing S3-compatible setups continue to work as before. Hetzner endpoint format like https://&lt;bucket-name&gt;.&lt;location&gt;.your-objectstorage.com is also supported.
        </p>
      </div>

      <div v-else>
        <p class="text-xs font-bold uppercase text-zinc-400 tracking-wider">Cloudflare R2 URL format</p>
        <p class="mt-1 text-xs text-zinc-500">
          Enter a URL like https://[ACCOUNT_ID].eu.r2.cloudflarestorage.com/[BUCKET]. Region and bucket are parsed automatically.
        </p>
      </div>
    </div>

    <div v-show="isS3Selected" class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs grid gap-4 md:grid-cols-2">
      <div v-if="isCloudflareR2Selected" class="md:col-span-2">
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Cloudflare R2 URL</label>
        <input
          v-model="form.storage.providerUrl"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          placeholder="https://accountid.eu.r2.cloudflarestorage.com/my-bucket"
        />
        <p class="mt-2 text-xs text-zinc-500">Use your account endpoint plus bucket path. Example: https://abc123.eu.r2.cloudflarestorage.com/media</p>
      </div>

      <div v-if="!isCloudflareR2Selected">
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Endpoint URL</label>
        <input
          v-model="form.storage.endpoint"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          placeholder="https://my-bucket.nbg1.your-objectstorage.com"
        />
      </div>

      <div v-if="!isCloudflareR2Selected">
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Region</label>
        <input
          v-model="form.storage.region"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          placeholder="eu-central-1"
        />
      </div>

      <div v-if="!isCloudflareR2Selected">
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Bucket</label>
        <input
          v-model="form.storage.bucket"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          placeholder="my-bucket"
        />
      </div>

      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Prefix (optional)</label>
        <input
          v-model="form.storage.prefix"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          placeholder="guild-a"
        />
      </div>

      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Access Key</label>
        <input
          v-model="form.storage.accessKey"
          type="text"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          autocomplete="off"
          :placeholder="form.storage.hasAccessKey ? 'Stored access key configured — leave blank to keep unchanged' : 'Enter access key'"
        />
      </div>

      <div>
        <label class="block text-xs font-bold text-zinc-400 uppercase mb-2 tracking-wider">Secret Key</label>
        <input
          v-model="form.storage.secretKey"
          type="password"
          class="w-full bg-zinc-950 text-white rounded-lg p-2.5 outline-hidden border border-white/10 focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/50"
          :disabled="storageLocked"
          autocomplete="new-password"
          :placeholder="form.storage.hasSecretKey ? 'Stored secret key configured — leave blank to keep unchanged' : 'Enter secret key'"
        />
      </div>

      <div class="md:col-span-2 flex items-center gap-3">
        <button
          class="bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-700 disabled:text-zinc-300 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
          :disabled="s3TestState === 'testing' || storageLocked"
          @click="testStorage"
        >
          {{ s3TestState === 'testing' ? 'Testing...' : isCloudflareR2Selected ? 'Test R2 Connection' : 'Test S3 Connection' }}
        </button>
        <p
          v-if="s3TestMessage"
          class="text-xs"
          :class="s3TestState === 'success' ? 'text-emerald-300' : s3TestState === 'error' ? 'text-rose-300' : 'text-zinc-500'"
        >
          {{ s3TestMessage }}
        </p>
      </div>
    </div>

    <p v-if="storageLockMessage" class="text-sm text-amber-200">{{ storageLockMessage }}</p>
  </div>
</template>
