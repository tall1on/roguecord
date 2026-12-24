<script setup lang="ts">
import { ref } from 'vue'
import { useChatStore } from '../../../stores/chat'

const chatStore = useChatStore()
const identityStatus = ref<string | null>(null)
const identityError = ref<string | null>(null)
const identityImportInput = ref<HTMLInputElement | null>(null)
const rotating = ref(false)
const confirmRotation = ref(false)

const resetIdentityMessages = () => {
  confirmRotation.value = false
  identityStatus.value = null
  identityError.value = null
}

const rotateIdentity = async () => {
  resetIdentityMessages()
  rotating.value = true
  try {
    await chatStore.rotateIdentity()
    identityStatus.value = 'New key saved. Export a fresh backup. Each updated server will migrate your account when you reconnect.'
  } catch (error) {
    identityError.value = error instanceof Error ? error.message : 'Could not save your new key. Check vault access and reload.'
  } finally {
    rotating.value = false
  }
}

const downloadIdentity = () => {
  resetIdentityMessages()
  const identity = chatStore.getStoredIdentityExport()

  if (!identity) {
    identityError.value = 'No client identity is available to export yet.'
    return
  }

  const blob = new Blob([JSON.stringify(identity, null, 2)], { type: 'application/json' })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  link.href = url
  link.download = `roguecord-identity-${timestamp}.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.URL.revokeObjectURL(url)
  identityStatus.value = 'Client identity exported successfully.'
}

const promptIdentityImport = () => {
  resetIdentityMessages()
  identityImportInput.value?.click()
}

const handleIdentityFileSelected = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0] ?? null

  if (!file) {
    return
  }

  const confirmed = window.confirm('Importing this identity will overwrite your current client identity. You may need to reconnect for all servers to recognize the new identity. Continue?')
  if (!confirmed) {
    target.value = ''
    return
  }

  void applyIdentityImport(file, target)
}

const applyIdentityImport = async (file: File, input: HTMLInputElement) => {
  resetIdentityMessages()

  try {
    const fileText = await file.text()
    await chatStore.importStoredIdentity(fileText)

    identityStatus.value = 'Client identity imported. Reconnect to active servers to start using it everywhere.'
  } catch (error) {
    identityError.value = error instanceof Error ? error.message : 'Failed to import identity file.'
  } finally {
    input.value = ''
  }
}
</script>

<template>
  <div class="space-y-6 max-w-2xl">
    <div class="bg-zinc-900 border border-white/5 rounded-xl p-5 shadow-xs space-y-4">
      <div>
        <h3 class="text-sm font-bold text-zinc-300 uppercase tracking-wider">Stored Identity</h3>
        <p class="text-sm text-zinc-400 mt-2">Vault: <code class="text-zinc-300 break-all">{{ chatStore.identityLocation }}</code></p>
      </div>

      <div class="rounded-lg border border-white/5 bg-zinc-950 p-4 space-y-2">
        <div class="flex items-center justify-between gap-4">
          <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">Status</span>
          <span class="text-sm font-medium" :class="chatStore.hasStoredIdentity ? 'text-emerald-400' : 'text-zinc-400'">
            {{ chatStore.identityInfo?.algorithm ?? (chatStore.identityLoadError ? 'Unavailable' : 'ML-DSA-87 on first sign-in') }}
          </span>
        </div>
        <template v-if="chatStore.identityInfo">
          <div class="flex items-center justify-between gap-4">
            <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">Migration keys</span>
            <span class="text-sm text-zinc-300">{{ chatStore.identityInfo.retained }} retained</span>
          </div>
          <div class="pt-2 border-t border-white/5">
            <span class="text-xs font-semibold uppercase tracking-wider text-zinc-500">SHA-256 fingerprint</span>
            <code class="block mt-1 text-xs text-zinc-300 font-mono break-all select-all">{{ chatStore.identityInfo.fingerprint }}</code>
          </div>
        </template>
      </div>

      <div v-if="chatStore.hasStoredIdentity" class="space-y-3">
        <p class="text-sm text-zinc-400">{{ chatStore.canUpgradeIdentity ? 'Upgrade to post-quantum ML-DSA-87 signatures.' : 'You use the latest supported signature standard.' }} Old keys stay in your vault to prove ownership when you reconnect.</p>
        <button v-if="!confirmRotation" :disabled="rotating" @click="confirmRotation = true" class="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded-lg font-medium disabled:opacity-50">
          {{ rotating ? 'Saving key...' : chatStore.canUpgradeIdentity ? 'Upgrade to ML-DSA-87' : 'Rotate key' }}
        </button>
        <div v-else class="rounded-lg border border-amber-500/20 p-3 text-sm text-amber-200">
          Only updated servers support ML-DSA-87. After migration, previous backups cannot sign in to that account. Export a new backup for your other devices.
          Private messages on this device stay, but your contacts see a new person, and messages still on their way to your old key are lost.
          <div class="flex gap-4 mt-3">
            <button @click="rotateIdentity" class="font-semibold underline">Confirm key change</button>
            <button @click="confirmRotation = false" class="text-zinc-300">Cancel</button>
          </div>
        </div>
      </div>

      <div v-if="identityStatus" class="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
        {{ identityStatus }}
      </div>

      <div v-if="identityError || chatStore.identityLoadError" role="alert" class="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
        {{ identityError || chatStore.identityLoadError }}
      </div>

      <div class="flex flex-wrap gap-3">
        <button :disabled="rotating || !chatStore.hasStoredIdentity" @click="downloadIdentity" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium disabled:opacity-50">
          Export Identity
        </button>
        <button :disabled="rotating" @click="promptIdentityImport" class="bg-zinc-800 hover:bg-zinc-700 text-white px-5 py-2.5 rounded-lg font-medium transition-colors duration-200 border border-white/10">
          Import Identity
        </button>
        <input ref="identityImportInput" type="file" accept="application/json,.json" class="hidden" @change="handleIdentityFileSelected" />
      </div>

      <p class="text-xs text-amber-300/80 bg-amber-500/10 border border-amber-500/20 rounded-lg px-4 py-3">
        Exports contain all private keys in plain text. Keep them secret. Importing replaces the entire vault.
      </p>
    </div>
  </div>
</template>
