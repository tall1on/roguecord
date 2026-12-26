<script setup lang="ts">
import { openServerCard } from '../../ui/serverCard'
import type { TagLook, WornTag } from '../../utils/serverTags'

/** The tag of a server next to a name. A click shows that server. */
const props = defineProps<{ tag: WornTag } | { tag: TagLook; plain: true }>()
const open = () => { if ('serverId' in props.tag) openServerCard(props.tag) }
const isPlain = 'plain' in props && props.plain
</script>

<template>
  <component
    :is="isPlain ? 'span' : 'button'"
    :type="isPlain ? undefined : 'button'"
    class="server-tag inline-flex h-4 max-w-24 shrink-0 items-center gap-0.5 self-center overflow-hidden rounded border border-white/10 bg-zinc-800 px-1 text-[10px] font-semibold leading-none text-zinc-300"
    :class="isPlain ? '' : 'cursor-pointer transition-colors hover:border-indigo-500/50 hover:bg-indigo-500/20 hover:text-white focus-visible:outline-2 focus-visible:outline-indigo-400 touch:h-6 touch:px-1.5'"
    :title="isPlain ? undefined : 'Look at this server'"
    :aria-label="isPlain ? undefined : `Server tag ${tag.text}: look at this server`"
    @click.stop="!isPlain && open()"
  >
    <span v-if="tag.emoji" v-twemoji="tag.emoji" class="inline-flex shrink-0" aria-hidden="true"></span>
    <bdi class="truncate">{{ tag.text }}</bdi>
  </component>
</template>
