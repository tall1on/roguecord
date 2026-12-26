<script setup lang="ts">
import { reactive } from 'vue'
import type { RichEmbedView } from '../../utils/richEmbedView'
import MessageText from './MessageText.vue'

defineProps<{ embeds: RichEmbedView[] }>()

/** Pictures that do not exist (any more) leave no hole. */
const broken = reactive(new Set<string>())
const show = (address: string | null): string | undefined => address && !broken.has(address) ? address : undefined
</script>

<template>
  <div class="mt-1.5 space-y-2">
    <article
      v-for="(embed, index) in embeds"
      :key="index"
      class="max-w-[520px] overflow-hidden rounded-lg border border-l-4 border-white/10 border-l-zinc-600 bg-zinc-900/70 px-3 py-2.5 text-sm"
      :style="embed.color ? { borderLeftColor: embed.color } : undefined"
    >
      <div class="flex gap-3">
        <div class="min-w-0 flex-1 space-y-1.5">
          <div v-if="embed.authorHtml !== null" class="flex items-center gap-2">
            <img v-if="show(embed.authorIcon)" :src="show(embed.authorIcon)" alt="" class="h-5 w-5 shrink-0 rounded-full object-cover" loading="lazy" @error="broken.add(embed.authorIcon!)" />
            <MessageText class="embed-author min-w-0" :html="embed.authorHtml" />
          </div>
          <MessageText v-if="embed.titleHtml !== null" class="embed-title" :html="embed.titleHtml" />
          <MessageText v-if="embed.descriptionHtml !== null" :html="embed.descriptionHtml" />
        </div>
        <img v-if="show(embed.thumbnail)" :src="show(embed.thumbnail)" alt="" class="h-16 w-16 shrink-0 rounded-md object-cover sm:h-20 sm:w-20" loading="lazy" @error="broken.add(embed.thumbnail!)" />
      </div>
      <dl v-if="embed.fields.length" class="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <div v-for="(field, fieldIndex) in embed.fields" :key="fieldIndex" class="min-w-0" :class="field.inline ? '' : 'col-span-full'">
          <dt><MessageText class="embed-field-name" :html="field.nameHtml" /></dt>
          <dd><MessageText class="embed-field" :html="field.valueHtml" /></dd>
        </div>
      </dl>
      <img v-if="show(embed.image)" :src="show(embed.image)" alt="" class="mt-2.5 max-h-[320px] max-w-full rounded-md object-contain" loading="lazy" @error="broken.add(embed.image!)" />
      <footer v-if="embed.footer || embed.time" class="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-500">
        <img v-if="show(embed.footerIcon)" :src="show(embed.footerIcon)" alt="" class="h-4 w-4 shrink-0 rounded-full object-cover" loading="lazy" @error="broken.add(embed.footerIcon!)" />
        <span class="min-w-0 break-words">{{ embed.footer }}<template v-if="embed.footer && embed.time"> · </template>{{ embed.time }}</span>
      </footer>
    </article>
  </div>
</template>

<style scoped>
/* The text of messages has a size and colour of its own. */
.embed-author { font-size: 13px; font-weight: 600; color: var(--color-zinc-200); }
.embed-title { font-size: 15px; font-weight: 600; color: var(--color-white); }
.embed-field-name { font-size: 12px; font-weight: 600; color: var(--color-zinc-400); }
.embed-field { font-size: 13px; }
.embed-author :deep(.msg-link) { color: inherit; text-decoration: none; }
.embed-author :deep(.msg-link:hover) { text-decoration: underline; }
</style>
