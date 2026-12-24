<script setup lang="ts">
import type { ChatViewEmbedView } from '../../utils/chatViewCore'
import { isTauri } from '../../utils/isTauri'
import { openExternalUrl } from '../../utils/openExternalUrl'

defineProps<{ embeds: ChatViewEmbedView[] }>()

const useTwitchWindow = isTauri() && window.location.origin === 'http://tauri.localhost'

const playTwitch = async (src: string) => {
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_twitch_player', { src })
  } catch (error) {
    console.error('Could not open Twitch player', error)
    await openExternalUrl(src)
  }
}
</script>

<template>
  <div class="mt-2 space-y-2">
    <div
      v-for="(embed, embedIndex) in embeds"
      :key="`${embed.url}-${embedIndex}`"
      :class="embed.containerClass"
    >
      <button
        v-if="useTwitchWindow && embed.type === 'twitch' && embed.iframeSrc"
        type="button"
        class="block w-full p-3 text-left hover:bg-[#30343b]"
        @click="playTwitch(embed.iframeSrc)"
      >
        <span class="block truncate text-sm font-medium text-white">{{ embed.title }}</span>
        <span class="text-xs text-violet-300">Play in Twitch window</span>
      </button>
      <iframe
        v-else-if="embed.iframeSrc"
        :src="embed.iframeSrc || ''"
        :class="embed.iframeClass"
        loading="lazy"
        referrerpolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowfullscreen
        sandbox="allow-same-origin allow-scripts allow-popups allow-presentation allow-popups-to-escape-sandbox"
      />

      <a
        v-else-if="embed.type === 'x'"
        :href="embed.url"
        target="_blank"
        rel="noopener noreferrer"
        class="block p-4 hover:bg-[#17181c] transition-colors"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <p class="text-xs uppercase tracking-wide text-sky-400">{{ embed.provider }}</p>
            <p class="mt-1 text-sm font-semibold text-white truncate">{{ embed.xAuthorHeading }}</p>
            <p v-if="embed.xMeta" class="mt-1 text-xs text-zinc-400 break-all">
              @{{ embed.xMeta?.username }} · Post {{ embed.xMeta?.postId }}
            </p>
            <p v-if="embed.description" class="mt-3 text-sm leading-6 text-zinc-200 whitespace-pre-wrap break-words">{{ embed.description }}</p>
            <img
              v-if="embed.xMediaSrc && embed.mediaType === 'image'"
              :src="embed.xMediaSrc || ''"
              alt="X post media"
              class="mt-3 max-h-[420px] w-full rounded-xl object-cover"
              loading="lazy"
            />
            <div
              v-else-if="embed.xMediaSrc && embed.mediaType === 'video'"
              class="mt-3 overflow-hidden rounded-xl border border-[#3f4147] bg-black"
            >
              <img
                :src="embed.xMediaSrc || ''"
                alt="X post video preview"
                class="max-h-[420px] w-full object-cover"
                loading="lazy"
              />
              <div class="flex items-center justify-between gap-3 border-t border-[#3f4147] px-3 py-2 text-xs text-zinc-300">
                <span>Video preview</span>
                <span class="rounded-full border border-[#4a4d55] px-2 py-1 uppercase tracking-wide">Open on X</span>
              </div>
            </div>
            <p class="mt-2 text-xs text-blue-300 truncate">{{ embed.displayUrl }}</p>
          </div>
          <div class="shrink-0 rounded-full border border-[#3f4147] px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-zinc-300">
            Open
          </div>
        </div>
      </a>

      <a
        v-if="embed.showFallbackLink"
        :href="embed.url"
        target="_blank"
        rel="noopener noreferrer"
        class="flex items-stretch gap-3 p-3 hover:bg-[#30343b] transition-colors"
      >
        <img
          v-if="embed.thumbnailUrl"
          :src="embed.thumbnailUrl"
          :alt="embed.title"
          class="w-20 h-20 object-cover rounded-md shrink-0"
          loading="lazy"
        />
        <div class="min-w-0 flex-1">
          <p class="text-xs uppercase tracking-wide text-gray-400">{{ embed.provider }}</p>
          <p class="text-sm font-medium text-white truncate">{{ embed.title }}</p>
          <p v-if="embed.description" class="text-xs text-gray-300 line-clamp-2 mt-1">{{ embed.description }}</p>
          <p class="text-xs text-blue-300 truncate mt-1">{{ embed.displayUrl }}</p>
        </div>
      </a>
    </div>
  </div>
</template>
