<script setup lang="ts">
import { computed } from 'vue'
import { Ear, Megaphone, Mic, MicOff, Music, UserRoundCog } from 'lucide-vue-next'
import { useKeybindsStore } from '../../stores/keybinds'
import { useSoundboardStore } from '../../stores/soundboard'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { useWebRtcStore } from '../../stores/webrtc'
import { useWhisperStore } from '../../stores/whisper'
import { openSoundboard } from '../../ui/soundboard'
import { openWhisperDialog } from '../../ui/voiceDialogs'
import { voiceGate } from '../../utils/voiceGate'
import HoldButton from './HoldButton.vue'

/** What a member can hold to talk in a special way, and why nobody hears them. Empty for most calls. */
const rtc = useWebRtcStore()
const control = useVoiceControlStore()
const whisper = useWhisperStore()
const keybinds = useKeybindsStore()
const soundboard = useSoundboardStore()

const keyHint = (id: 'whisper' | 'prioritySpeaker') => keybinds.bindings[id] ? ` (${keybinds.format(keybinds.bindings[id])})` : ''
const canTalk = computed(() => !control.speakProblem && !rtc.isMuted && !rtc.isDeafened)
const status = computed(() => {
  if (control.speakProblem) return control.speakProblem
  if (whisper.isWhispering) {
    const heard = whisper.reached === null ? '' : whisper.reached === 0 ? ' Nobody hears you.' : ` ${whisper.reached} ${whisper.reached === 1 ? 'person hears' : 'people hear'} you.`
    return `Whispering to ${whisper.targetLabel}.${heard}`
  }
  return control.priorityNames.length ? `${control.priorityNames.join(', ')} ${control.priorityNames.length === 1 ? 'has' : 'have'} priority` : ''
})
const hasTools = computed(() => rtc.usesTalkKey || control.canUsePriority || whisper.canWhisper)
</script>

<template>
  <div v-if="status || (canTalk && hasTools) || soundboard.canPlay || soundboard.latest" class="flex flex-col gap-1.5">
    <p v-if="status" class="flex items-center gap-1.5 text-xs font-medium" :class="control.speakProblem ? 'text-amber-300' : 'text-indigo-300'" role="status">
      <component :is="control.speakProblem ? MicOff : whisper.isWhispering ? Ear : Megaphone" class="h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0 break-words">{{ status }}</span>
    </p>
    <p v-if="soundboard.latest" class="flex items-center gap-1.5 text-xs font-medium text-indigo-300" role="status">
      <Music class="h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0 truncate">{{ soundboard.latest.by }} played {{ soundboard.latest.emoji ? `${soundboard.latest.emoji} ` : '' }}{{ soundboard.latest.name }}</span>
    </p>
    <div v-if="(canTalk && hasTools) || soundboard.canPlay" class="flex w-full gap-1.5">
      <template v-if="canTalk">
        <HoldButton v-if="rtc.usesTalkKey" :active="rtc.talking || voiceGate.talkHeld" title="Hold to talk" @hold="voiceGate.talkHeld = $event"><Mic class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Talk</span></HoldButton>
        <HoldButton v-if="control.canUsePriority" :active="voiceGate.priorityHeld" :title="`Hold to talk with priority${keyHint('prioritySpeaker')}`" @hold="control.setPriority"><Megaphone class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Priority</span></HoldButton>
        <template v-if="whisper.canWhisper">
          <HoldButton v-if="whisper.hasTargets" :active="whisper.isWhispering" :title="`Hold to whisper to ${whisper.targetLabel}${keyHint('whisper')}`" @hold="whisper.hold"><Ear class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Whisper</span></HoldButton>
          <button type="button" class="flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-zinc-800 px-2 py-1.5 text-xs font-semibold text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-white phone:min-h-11 phone:min-w-11" :class="whisper.hasTargets ? '' : 'flex-1'" title="Choose who hears your whisper" aria-label="Choose who hears your whisper" @click="openWhisperDialog()">
            <component :is="whisper.hasTargets ? UserRoundCog : Ear" class="h-3.5 w-3.5 shrink-0" /><span v-if="!whisper.hasTargets">Whisper…</span>
          </button>
        </template>
      </template>
      <button v-if="soundboard.canPlay" type="button" class="flex min-w-0 items-center justify-center gap-1.5 rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-semibold text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-white phone:min-h-11 phone:min-w-11" :class="canTalk && hasTools ? 'shrink-0' : 'flex-1'" title="Play sounds for everybody in the call" aria-label="Soundboard" aria-haspopup="dialog" @click="openSoundboard()">
        <Music class="h-3.5 w-3.5 shrink-0" /><span v-if="!canTalk || !hasTools" class="truncate">Sounds</span>
      </button>
    </div>
  </div>
</template>
