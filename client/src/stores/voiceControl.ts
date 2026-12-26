import { defineStore } from 'pinia'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { openDialog } from '../ui/dialogs'
import { notify } from '../ui/notices'
import { channelPasswords, prioritySpeakers, voiceGate } from '../utils/voiceGate'
import { useCallHostStore } from './callHost'
import { useChatStore } from './chat'
import { onCallEvent } from './serverEvents'
import { useWebRtcStore } from './webrtc'

const VoicePasswordDialog = defineAsyncComponent(() => import('../components/voice/VoicePasswordDialog.vue'))
const ACTIVITY_INTERVAL_MS = 30_000

/** What the server and its moderators decide about a call: who may speak, where people are moved, who has priority. */
export const useVoiceControlStore = defineStore('voiceControl', () => {
  const chat = useChatStore()
  const host = useCallHostStore()
  const rtc = useWebRtcStore()

  /** What the server of this call can do. 0 is an older server. */
  const serverVersion = ref(0)
  const channel = computed(() => host.channels.find(({ id }) => id === rtc.activeVoiceChannelId))
  const self = computed(() => rtc.voiceParticipants.find(({ id }) => id === host.currentUser?.id))
  const isServerMuted = computed(() => !!channel.value && self.value?.isServerMuted === true)
  const isServerDeafened = computed(() => !!channel.value && self.value?.isServerDeafened === true)

  /** Why nobody hears this member, whatever they do. Empty if they can speak. */
  const speakProblem = computed(() => {
    // Older servers have other rights.
    if (!channel.value || serverVersion.value < 2) return ''
    if (isServerMuted.value) return 'A moderator muted you'
    if (channel.value.afk_minutes != null) return 'Nobody can speak in the AFK channel'
    return host.canInChannel(channel.value.id, 'speak') ? '' : 'You cannot speak here'
  })
  const needsKey = computed(() => serverVersion.value >= 2 && !!channel.value && !host.canInChannel(channel.value.id, 'use_voice_activity'))
  const micLabel = computed(() => speakProblem.value
    || (rtc.isDeafened ? 'Undeafen and stay muted' : rtc.isMuted ? 'Unmute' : 'Mute'))
  const isMicOff = computed(() => rtc.isMuted || rtc.isDeafened || !!speakProblem.value)

  watch([speakProblem, needsKey], () => {
    voiceGate.silenced = !!speakProblem.value
    voiceGate.needsKey = needsKey.value
  }, { immediate: true, flush: 'sync' })

  // The server only lets somebody without the right through while a key is held, so it has to know.
  watch(() => needsKey.value && (rtc.talking || voiceGate.talkHeld || voiceGate.priorityHeld), (talking) => {
    if (rtc.activeVoiceChannelId) host.send('voice_talking', { channel_id: rtc.activeVoiceChannelId, talking })
  }, { flush: 'sync' })

  /** What the member was told last. */
  const told = { muted: false, deafened: false }
  const tellRestrictions = () => {
    const now = { muted: isServerMuted.value, deafened: isServerDeafened.value }
    if (now.muted !== told.muted) notify(now.muted ? 'A moderator muted you. Nobody can hear you.' : 'You are no longer muted by a moderator.')
    if (now.deafened !== told.deafened) notify(now.deafened ? 'A moderator deafened you. You cannot hear anybody.' : 'You are no longer deafened by a moderator.')
    Object.assign(told, now)
  }
  onCallEvent('voice_state_updated', ({ channel_id, user_id }) => {
    if (channel_id === rtc.activeVoiceChannelId && user_id === host.currentUser?.id) tellRestrictions()
  })

  // --- Priority speaker ---

  const canUsePriority = computed(() => serverVersion.value >= 2 && !!channel.value && !speakProblem.value
    && host.canInChannel(channel.value.id, 'priority_speaker'))
  /** The member silenced themselves. */
  const isSelfMuted = computed(() => rtc.isMuted || rtc.isDeafened || rtc.muteHeld)
  /** Returns whether it means something right now. */
  const setPriority = (held: boolean): boolean => {
    const active = held && canUsePriority.value && !isSelfMuted.value
    if (voiceGate.priorityHeld !== active) {
      voiceGate.priorityHeld = active
      if (rtc.activeVoiceChannelId) host.send('voice_priority', { channel_id: rtc.activeVoiceChannelId, active })
    }
    return active || !held
  }
  watch([canUsePriority, isSelfMuted], () => {
    if (voiceGate.priorityHeld && (!canUsePriority.value || isSelfMuted.value)) setPriority(false)
  })
  const priorityNames = computed(() => rtc.voiceParticipants.filter(({ id }) => prioritySpeakers.has(id)).map(({ username }) => username))

  onCallEvent('voice_priority_changed', ({ channel_id, user_id, active }) => {
    if (channel_id !== rtc.activeVoiceChannelId) return
    if (active) prioritySpeakers.add(user_id)
    else prioritySpeakers.delete(user_id)
  })
  onCallEvent('user_left_voice', ({ channel_id, user_id }) => {
    if (channel_id === rtc.activeVoiceChannelId) prioritySpeakers.delete(user_id)
  })
  watch(() => rtc.activeVoiceChannelId, () => {
    serverVersion.value = 0
    voiceGate.priorityHeld = false
    voiceGate.talkHeld = false
    Object.assign(told, { muted: false, deafened: false })
    prioritySpeakers.clear()
  }, { flush: 'sync' })

  // --- Getting in, being moved and being removed ---

  onCallEvent('voice_channel_joined', ({ channel_id, voice_version, users }) => {
    if (channel_id !== rtc.activeVoiceChannelId) return
    serverVersion.value = Number(voice_version) || 0
    for (const user of users ?? []) if (user.isPriority) prioritySpeakers.add(user.id)
    tellRestrictions()
  })

  /** Older servers let everybody join and do not know the right. */
  const canJoin = (channelId: string) => !chat.hasChannelPermissions || chat.canInChannel(channelId, 'connect')

  const channelName = (id: string) => host.channels.find((entry) => entry.id === id)?.name ?? 'the channel'

  onCallEvent('voice_join_refused', ({ channel_id, reason, message }) => {
    if (channel_id !== rtc.activeVoiceChannelId) return
    const { isViewed: isHere, serverName } = host
    rtc.leaveVoiceChannel({ takenOver: true })
    if (reason !== 'password' && reason !== 'wrong_password') return notify(message)
    channelPasswords.delete(channel_id)
    if (!isHere) return notify(`${channelName(channel_id)} on ${serverName} needs a password.`)
    openDialog(VoicePasswordDialog, { channelId: channel_id, channelName: channelName(channel_id), wrong: reason === 'wrong_password' })
  })
  const joinWithPassword = (channelId: string, password: string) => {
    channelPasswords.set(channelId, password)
    rtc.joinVoiceChannel(channelId)
  }

  onCallEvent('voice_moved', ({ from_channel_id, channel_id, reason }) => {
    if (rtc.activeVoiceChannelId !== from_channel_id) return
    const wasOpen = chat.activeMainPanel.type === 'voice' && chat.activeMainPanel.channelId === from_channel_id
    rtc.leaveVoiceChannel({ takenOver: true })
    if (wasOpen) chat.setActiveVoicePanel(channel_id)
    rtc.joinVoiceChannel(channel_id, { stay: true })
    notify(`You were moved to ${channelName(channel_id)}${reason === 'afk' ? ', because you were away' : ''}.`)
  })
  onCallEvent('voice_session_taken_over', ({ reason }) => {
    if (reason === 'disconnected') notify('A moderator disconnected you from the call.')
    else if (reason === 'no_access') notify('You left the call, because you may not be in that channel anymore.')
  })
  watch(() => host.connectionId, () => {
    for (const id of [...channelPasswords.keys()]) if (id !== rtc.activeVoiceChannelId) channelPasswords.delete(id)
  })

  // --- Being there, for the AFK channel ---

  let lastActivity = 0
  const reportActivity = () => {
    const now = Date.now()
    if (now - lastActivity < ACTIVITY_INTERVAL_MS || !rtc.activeVoiceChannelId || serverVersion.value < 2) return
    if (!host.channels.some(({ afk_minutes }) => afk_minutes != null)) return
    lastActivity = now
    host.send('voice_activity', { channel_id: rtc.activeVoiceChannelId })
  }
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) window.addEventListener(type, reportActivity, { passive: true, capture: true })

  // --- Acting on others ---

  const act = async (type: string, payload: { channel_id: string; user_id: string; [key: string]: unknown }) => {
    try {
      await chat.request(type, payload, (message) =>
        message.type === 'voice_member_updated' && message.payload.user_id === payload.user_id ? true : null)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'That did not work')
    }
  }
  const restrictMember = (channel_id: string, user_id: string, kind: 'mute' | 'deafen', active: boolean) =>
    act('voice_restrict_member', { channel_id, user_id, kind, active })
  const moveMember = (channel_id: string, user_id: string, target_channel_id: string) =>
    act('voice_move_member', { channel_id, user_id, target_channel_id })
  const disconnectMember = (channel_id: string, user_id: string) => act('voice_disconnect_member', { channel_id, user_id })

  /** Whether this member may do this to somebody in a call. Older servers never say who is muted by others. */
  const canActOn = (channelId: string, userId: string, permission: 'mute_members' | 'deafen_members' | 'move_members') => {
    const target = rtc.channelParticipants.get(channelId)?.find(({ id }) => id === userId)
    const user = chat.users.find(({ id }) => id === userId)
    return target?.isServerMuted !== undefined && userId !== chat.currentUser?.id && !!user
      && chat.canInChannel(channelId, permission)
      && chat.getUserHighestRolePosition(user) < chat.getUserHighestRolePosition(chat.currentUser)
  }
  /** Voice channels a member can be moved to from this one. */
  const moveTargets = (channelId: string) => chat.activeServerChannels.filter(({ id, type }) =>
    type === 'voice' && id !== channelId && chat.canInChannel(id, 'move_members'))

  return {
    serverVersion, isServerMuted, isServerDeafened, isSelfMuted, speakProblem, needsKey, micLabel, isMicOff,
    canUsePriority, setPriority, priorityNames,
    canJoin, joinWithPassword, restrictMember, moveMember, disconnectMember, canActOn, moveTargets
  }
})
