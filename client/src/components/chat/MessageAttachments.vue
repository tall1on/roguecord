<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { ChatViewAttachmentView } from '../../utils/chatViewCore'
import { getFileCategoryIcon } from '../../utils/fileIcons'
import { openExternalUrl } from '../../utils/openExternalUrl'

defineProps<{ attachments: ChatViewAttachmentView[] }>()

const MessageAttachmentVideoPlayer = defineAsyncComponent(() => import('./MessageAttachmentVideoPlayer.vue'))

const openMessageAttachment = async (attachmentUrl: string | null | undefined, event: MouseEvent) => {
  const normalizedUrl = attachmentUrl?.trim()
  if (!normalizedUrl) {
    event.preventDefault()
    return
  }

  event.preventDefault()
  const opened = await openExternalUrl(normalizedUrl)
  if (!opened && !window.open(normalizedUrl, '_blank', 'noopener,noreferrer')) {
    window.location.href = normalizedUrl
  }
}
</script>

<template>
  <div class="mt-2 space-y-2">
    <div
      v-for="attachment in attachments"
      :key="attachment.id"
      class="max-w-[420px] space-y-2"
    >
      <div
        v-if="attachment.inlineKind === 'video' || attachment.inlineKind === 'audio'"
        class="media-attachment-embed"
        :class="{
          'media-attachment-embed--audio': attachment.inlineKind === 'audio'
        }"
      >
        <div v-if="attachment.inlineKind === 'audio'" class="media-attachment-embed__meta">
          <p class="media-attachment-embed__title">{{ attachment.displayLabel }}</p>
          <p class="media-attachment-embed__subtitle">{{ attachment.sizeLabel }}</p>
        </div>
        <MessageAttachmentVideoPlayer
          v-if="attachment.inlineKind === 'video'"
          :src="attachment.url || ''"
          :title="attachment.displayLabel"
        />
        <audio
          v-else
          :src="attachment.url || ''"
          class="media-attachment-embed__media media-attachment-embed__media--audio"
          controls
          preload="metadata"
        ></audio>
      </div>
      <img
        v-if="attachment.inlineKind === 'image'"
        :src="attachment.url || ''"
        :alt="attachment.displayLabel"
        class="block max-h-[420px] max-w-full rounded-lg border border-white/10 bg-zinc-950/60 object-contain"
        loading="lazy"
      />
      <a
        v-if="attachment.inlineKind !== 'audio'"
        :href="attachment.url || '#'"
        target="_blank"
        rel="noopener noreferrer"
        class="flex items-center gap-3 rounded-lg border border-white/10 bg-zinc-900/70 px-3 py-2 text-sm text-zinc-200 transition-colors hover:bg-zinc-800/80"
        @click="openMessageAttachment(attachment.url, $event)"
      >
        <component :is="getFileCategoryIcon(attachment.fileCategory)" class="w-4 h-4 shrink-0" :class="attachment.iconClass" />
        <div class="min-w-0 flex-1">
          <p class="truncate">{{ attachment.displayLabel }}</p>
          <p class="text-xs text-zinc-500">{{ attachment.sizeLabel }}</p>
        </div>
        <span v-if="attachment.isInline" class="shrink-0 text-[11px] uppercase tracking-wide text-zinc-500">Open</span>
      </a>
    </div>
  </div>
</template>
