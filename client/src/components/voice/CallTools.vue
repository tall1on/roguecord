<script setup lang="ts">
import { computed } from 'vue'
import { Ear, Megaphone, Mic, MicOff, UserRoundCog } from 'lucide-vue-next'
import { useKeybindsStore } from '../../stores/keybinds'
import { useVoiceControlStore } from '../../stores/voiceControl'
import { useWebRtcStore } from '../../stores/webrtc'
import { useWhisperStore } from '../../stores/whisper'
import { openWhisperDialog } from '../../ui/voiceDialogs'
import { voiceGate } from '../../utils/voiceGate'
import HoldButton from './HoldButton.vue'

/** What a member can hold to talk in a special way, and why nobody hears them. Empty for most calls. */
const rtc = useWebRtcStore()
const control = useVoiceControlStore()
const whisper = useWhisperStore()
const keybinds = useKeybindsStore()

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
  <div v-if="status || (canTalk && hasTools)" class="flex flex-col gap-1.5">
    <p v-if="status" class="flex items-center gap-1.5 text-xs font-medium" :class="control.speakProblem ? 'text-amber-300' : 'text-indigo-300'" role="status">
      <component :is="control.speakProblem ? MicOff : whisper.isWhispering ? Ear : Megaphone" class="h-3.5 w-3.5 shrink-0" />
      <span class="min-w-0 break-words">{{ status }}</span>
    </p>
    <div v-if="canTalk && hasTools" class="flex w-full gap-1.5">
      <HoldButton v-if="rtc.usesTalkKey" :active="rtc.talking || voiceGate.talkHeld" title="Hold to talk" @hold="voiceGate.talkHeld = $event"><Mic class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Talk</span></HoldButton>
      <HoldButton v-if="control.canUsePriority" :active="voiceGate.priorityHeld" :title="`Hold to talk with priority${keyHint('prioritySpeaker')}`" @hold="control.setPriority"><Megaphone class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Priority</span></HoldButton>
      <template v-if="whisper.canWhisper">
        <HoldButton v-if="whisper.hasTargets" :active="whisper.isWhispering" :title="`Hold to whisper to ${whisper.targetLabel}${keyHint('whisper')}`" @hold="whisper.hold"><Ear class="h-3.5 w-3.5 shrink-0" /><span class="truncate">Whisper</span></HoldButton>
        <button type="button" class="flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-zinc-800 px-2 py-1.5 text-xs font-semibold text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-white phone:min-h-11 phone:min-w-11" :class="whisper.hasTargets ? '' : 'flex-1'" title="Choose who hears your whisper" aria-label="Choose who hears your whisper" @click="openWhisperDialog()">
          <component :is="whisper.hasTargets ? UserRoundCog : Ear" class="h-3.5 w-3.5 shrink-0" /><span v-if="!whisper.hasTargets">Whisper…</span>
        </button>
      </template>
    </div>
  </div>
</template>
