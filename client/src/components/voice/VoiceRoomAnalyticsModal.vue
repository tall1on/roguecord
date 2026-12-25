<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { Activity, RefreshCw, Users, Wifi, Video, Mic, X, AlertTriangle } from 'lucide-vue-next'
import { useWebRtcStore } from '../../stores/webrtc'
import { getHour12 } from '../../utils/timeFormat'

const visible = defineModel<boolean>('visible', { required: true })

const props = defineProps<{
  channelId: string | null
  channelName: string
}>()

const webrtcStore = useWebRtcStore()
let refreshInterval: number | null = null

const analytics = computed<any | null>(() => webrtcStore.roomAnalytics)
const summary = computed<any>(() => analytics.value?.summary ?? {})
const participants = computed<any[]>(() => Array.isArray(analytics.value?.participants) ? analytics.value.participants : [])
const isLoading = computed(() => webrtcStore.roomAnalyticsLoading && !analytics.value)
const errorMessage = computed(() => analytics.value?.error ?? null)

const stopRefresh = () => {
  if (refreshInterval !== null) {
    window.clearInterval(refreshInterval)
    refreshInterval = null
  }
}

const refresh = () => {
  if (!props.channelId) return
  webrtcStore.requestRoomAnalytics(props.channelId)
}

const startRefresh = () => {
  stopRefresh()
  refresh()
  refreshInterval = window.setInterval(refresh, 2000)
}

watch(visible, (nextVisible) => {
  if (nextVisible) {
    startRefresh()
  } else {
    stopRefresh()
  }
}, { immediate: true })

const handleKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && visible.value) {
    visible.value = false
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown))
onUnmounted(() => {
  stopRefresh()
  window.removeEventListener('keydown', handleKeydown)
})

const formatKbps = (value: unknown) => {
  const numeric = Number(value || 0)
  if (!Number.isFinite(numeric)) return '0 kbps'
  if (numeric >= 1000) return `${(numeric / 1000).toFixed(2)} Mbps`
  return `${Math.round(numeric * 100) / 100} kbps`
}

const formatMs = (value: unknown) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return `${Math.round(Number(value) * 10) / 10} ms`
}

const formatBytes = (value: unknown) => {
  const numeric = Number(value || 0)
  if (!Number.isFinite(numeric) || numeric <= 0) return '0 B'
  if (numeric >= 1024 ** 3) return `${(numeric / 1024 ** 3).toFixed(2)} GB`
  if (numeric >= 1024 ** 2) return `${(numeric / 1024 ** 2).toFixed(2)} MB`
  if (numeric >= 1024) return `${(numeric / 1024).toFixed(1)} KB`
  return `${Math.round(numeric)} B`
}

const formatPercent = (value: unknown) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return `${Number(value).toFixed(2)}%`
}

const formatCount = (value: unknown) => {
  const numeric = Number(value || 0)
  if (!Number.isFinite(numeric)) return '0'
  return numeric.toLocaleString()
}

const formatTime = (value: unknown) => {
  const numeric = Number(value || 0)
  if (!numeric) return '—'
  return new Date(numeric).toLocaleTimeString([], { hour12: getHour12() })
}

const candidateLabel = (candidate: any) => {
  if (!candidate) return '—'
  const type = candidate.candidate_type || candidate.candidateType || '?'
  const protocol = candidate.protocol || '?'
  const address = candidate.address || '?'
  const port = candidate.port ?? '?'
  return `${type}/${protocol} ${address}:${port}`
}

const pairLabel = (pair: any) => {
  if (!pair) return 'No candidate pair yet'
  return `${candidateLabel(pair.local_candidate)} ↔ ${candidateLabel(pair.remote_candidate)}`
}

const candidateType = (candidate: any): string => {
  return String(candidate?.candidate_type || candidate?.candidateType || '').toLowerCase()
}

const isRelayedParticipant = (participant: any) => {
  const transports = participant?.client?.transports ?? []
  return transports.some((transport: any) => candidateType(transport?.selected_candidate_pair?.local_candidate) === 'relay')
}

const stateBadgeClass = (state: unknown) => {
  const normalized = String(state || '').toLowerCase()
  if (normalized === 'connected' || normalized === 'succeeded' || normalized === 'completed') {
    return 'bg-green-500/10 text-green-300 border-green-500/30'
  }
  if (normalized === 'checking' || normalized === 'connecting' || normalized === 'new' || normalized === 'in-progress' || normalized === 'in_progress') {
    return 'bg-amber-500/10 text-amber-300 border-amber-500/30'
  }
  if (normalized === 'failed' || normalized === 'disconnected' || normalized === 'closed') {
    return 'bg-red-500/10 text-red-300 border-red-500/30'
  }
  return 'bg-zinc-800 text-zinc-300 border-white/10'
}

const stateCountEntries = (value: any) => {
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).map(([state, count]) => ({ state, count: Number(count) }))
}

const totalParticipantKbps = (participant: any) => {
  const transports = participant?.client?.transports ?? []
  return transports.reduce((sum: number, transport: any) => sum + Number(transport?.out_bitrate_kbps || 0) + Number(transport?.in_bitrate_kbps || 0), 0)
}

const participantPing = (participant: any) => {
  const transports = participant?.client?.transports ?? []
  for (const transport of transports) {
    const rtt = transport?.selected_candidate_pair?.current_round_trip_time_ms
    if (rtt !== null && rtt !== undefined) return rtt
  }
  return null
}
</script>

<template>
  <div
    v-if="visible"
    class="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs phone-sheet"
    role="dialog"
    aria-modal="true"
    aria-label="Voice Room Analytics"
    @click.self="visible = false"
  >
    <div class="flex max-h-[88vh] phone:h-full phone:max-h-none w-full max-w-6xl flex-col overflow-hidden rounded-2xl phone:rounded-none phone:border-0 border border-white/10 bg-zinc-950 shadow-2xl">
      <header class="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 py-4 phone:px-3 phone:py-2">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <Activity class="h-5 w-5 shrink-0 text-indigo-400" />
            <h2 class="truncate text-lg font-bold text-white">Room Analytics</h2>
            <span class="phone:hidden rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-300">UDP only</span>
          </div>
          <p class="mt-1 truncate text-xs text-zinc-400">
            {{ channelName }}
            <span v-if="analytics?.generated_at"> · updated {{ formatTime(analytics.generated_at) }}</span>
            <span v-if="analytics?.error" class="ml-2 text-amber-300">· {{ analytics.error }}</span>
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            class="flex items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
            :disabled="!channelId"
            aria-label="Refresh"
            @click="refresh"
          >
            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': webrtcStore.roomAnalyticsLoading }" />
            <span class="phone:hidden">Refresh</span>
          </button>
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-zinc-900 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-white"
            aria-label="Close room analytics"
            @click="visible = false"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4 phone:px-3">
        <div v-if="isLoading" class="flex flex-col items-center justify-center gap-3 py-16 text-zinc-400">
          <RefreshCw class="h-6 w-6 animate-spin text-indigo-400" />
          <p class="text-sm font-medium">Collecting room analytics from all connected participants...</p>
        </div>

        <template v-else>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                <Users class="h-3.5 w-3.5" /> Participants
              </div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatCount(summary.participants) }}</div>
              <div class="text-[11px] text-zinc-400">{{ formatCount(summary.clients_reporting) }} reporting</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="text-[10px] font-bold uppercase tracking-wider text-zinc-500">Relay / Direct</div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatCount(summary.relayed_participants) }} / {{ formatCount(summary.direct_participants) }}</div>
              <div class="text-[11px] text-zinc-400">TURN / P2P-style</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                <Wifi class="h-3.5 w-3.5" /> Avg Ping
              </div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatMs(summary.avg_ping_ms) }}</div>
              <div class="text-[11px] text-zinc-400">selected ICE pair</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="text-[10px] font-bold uppercase tracking-wider text-zinc-500">Out Bandwidth</div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatKbps(summary.total_out_bitrate_kbps) }}</div>
              <div class="text-[11px] text-zinc-400">all clients upload</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="text-[10px] font-bold uppercase tracking-wider text-zinc-500">In Bandwidth</div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatKbps(summary.total_in_bitrate_kbps) }}</div>
              <div class="text-[11px] text-zinc-400">all clients download</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                <Mic class="h-3.5 w-3.5" /> Audio
              </div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatCount(summary.audio_streams) }}</div>
              <div class="text-[11px] text-zinc-400">client RTP streams</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                <Video class="h-3.5 w-3.5" /> Video
              </div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatCount(summary.video_streams) }}</div>
              <div class="text-[11px] text-zinc-400">client RTP streams</div>
            </div>
            <div class="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
              <div class="text-[10px] font-bold uppercase tracking-wider text-zinc-500">Server Tracks</div>
              <div class="mt-1.5 text-xl font-bold text-white">{{ formatCount(summary.total_producers) }} / {{ formatCount(summary.total_consumers) }}</div>
              <div class="text-[11px] text-zinc-400">producers / consumers</div>
            </div>
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-zinc-900/40 px-3 py-2 text-[11px] text-zinc-400">
            <span class="font-bold uppercase tracking-wider text-zinc-500">Server ICE</span>
            <span v-for="entry in stateCountEntries(summary.server_ice_states)" :key="`ice-${entry.state}`" class="rounded-full border px-2 py-0.5 font-semibold" :class="stateBadgeClass(entry.state)">{{ entry.state }}: {{ entry.count }}</span>
            <span v-if="stateCountEntries(summary.server_ice_states).length === 0">—</span>
            <span class="ml-2 font-bold uppercase tracking-wider text-zinc-500">Server DTLS</span>
            <span v-for="entry in stateCountEntries(summary.server_dtls_states)" :key="`dtls-${entry.state}`" class="rounded-full border px-2 py-0.5 font-semibold" :class="stateBadgeClass(entry.state)">{{ entry.state }}: {{ entry.count }}</span>
            <span v-if="stateCountEntries(summary.server_dtls_states).length === 0">—</span>
            <span class="ml-2 font-bold uppercase tracking-wider text-zinc-500">Client Transport</span>
            <span v-for="entry in stateCountEntries(summary.client_connection_states)" :key="`client-${entry.state}`" class="rounded-full border px-2 py-0.5 font-semibold" :class="stateBadgeClass(entry.state)">{{ entry.state }}: {{ entry.count }}</span>
            <span v-if="stateCountEntries(summary.client_connection_states).length === 0">—</span>
          </div>

          <div v-if="errorMessage" class="mt-4 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">
            <AlertTriangle class="h-4 w-4 shrink-0" />
            {{ errorMessage }}
          </div>

          <div v-else-if="participants.length === 0" class="mt-6 rounded-xl border border-white/10 bg-zinc-900/40 px-4 py-10 text-center text-sm text-zinc-400">
            No connected participants found in this voice channel.
          </div>

          <div v-else class="mt-4 space-y-4">
            <article
              v-for="(participant, index) in participants"
              :key="participant.username || index"
              class="rounded-xl border border-white/10 bg-zinc-900/60 p-4"
            >
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="text-sm font-bold text-white">{{ participant.username || 'Unknown user' }}</h3>
                    <span class="rounded-full border px-2 py-0.5 text-[10px] font-semibold" :class="isRelayedParticipant(participant) ? 'border-indigo-400/30 bg-indigo-500/10 text-indigo-300' : 'border-zinc-600 bg-zinc-800 text-zinc-300'">
                      {{ isRelayedParticipant(participant) ? 'TURN relay' : 'Direct / pending' }}
                    </span>
                    <span v-if="participant.client_report_stale" class="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      {{ participant.client ? 'stale report' : 'no report yet' }}
                    </span>
                  </div>
                  <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                    <span>Anonymous IP: <span class="font-mono text-zinc-200">{{ participant.connection_ip || 'unknown' }}</span></span>
                    <span>Ping: <span class="text-zinc-200">{{ formatMs(participantPing(participant)) }}</span></span>
                    <span>Client bandwidth: <span class="text-zinc-200">{{ formatKbps(totalParticipantKbps(participant)) }}</span></span>
                    <span v-if="participant.client_report_age_ms !== null">Report age: <span class="text-zinc-200">{{ participant.client_report_age_ms }} ms</span></span>
                  </div>
                </div>
              </div>

              <div class="mt-3 grid gap-3 lg:grid-cols-2">
                <section class="rounded-lg border border-white/5 bg-zinc-950/60 p-3">
                  <h4 class="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Server transports</h4>
                  <div v-if="(participant.server?.transports ?? []).length === 0" class="mt-2 text-xs text-zinc-500">No mediasoup transports</div>
                  <div v-for="transport in (participant.server?.transports ?? [])" :key="transport.transport_id" class="mt-2 rounded-md border border-white/5 bg-zinc-900/60 p-2.5 text-[11px]">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-zinc-300">{{ transport.direction || 'unknown' }}</span>
                      <span class="font-mono text-[10px] text-zinc-500 break-all">{{ transport.transport_id }}</span>
                      <span class="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold" :class="stateBadgeClass(transport.ice_state)">ICE {{ transport.ice_state }}</span>
                      <span class="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold" :class="stateBadgeClass(transport.dtls_state)">DTLS {{ transport.dtls_state }}</span>
                    </div>
                    <div class="mt-1.5 text-zinc-400">
                      Tuple:
                      <span v-if="transport.selected_tuple" class="font-mono text-zinc-200">
                        {{ transport.selected_tuple.local_ip }}:{{ transport.selected_tuple.local_port }} ↔ {{ transport.selected_tuple.remote_ip }}:{{ transport.selected_tuple.remote_port }} ({{ transport.selected_tuple.protocol }})
                      </span>
                      <span v-else class="text-zinc-500">none</span>
                    </div>
                    <div class="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-zinc-400">
                      <span>RTP out: <span class="text-zinc-200">{{ formatKbps(transport.rtp_send_bitrate_kbps) }}</span></span>
                      <span>RTP in: <span class="text-zinc-200">{{ formatKbps(transport.rtp_recv_bitrate_kbps) }}</span></span>
                      <span>Total out: <span class="text-zinc-200">{{ formatKbps(transport.send_bitrate_kbps) }}</span></span>
                      <span>Total in: <span class="text-zinc-200">{{ formatKbps(transport.recv_bitrate_kbps) }}</span></span>
                      <span>Bytes out: <span class="text-zinc-200">{{ formatBytes(transport.bytes_sent) }}</span></span>
                      <span>Bytes in: <span class="text-zinc-200">{{ formatBytes(transport.bytes_received) }}</span></span>
                    </div>
                  </div>
                </section>

                <section class="rounded-lg border border-white/5 bg-zinc-950/60 p-3">
                  <h4 class="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Server producers / consumers</h4>
                  <div v-if="(participant.server?.producers ?? []).length === 0 && (participant.server?.consumers ?? []).length === 0" class="mt-2 text-xs text-zinc-500">No producers or consumers</div>
                  <div v-for="producer in (participant.server?.producers ?? [])" :key="producer.producer_id" class="mt-2 rounded-md border border-white/5 bg-zinc-900/60 p-2.5 text-[11px]">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase text-indigo-300">Producer {{ producer.kind }}</span>
                      <span v-if="producer.source" class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">{{ producer.source }}</span>
                      <span v-if="producer.paused" class="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">paused</span>
                      <span class="font-mono text-[10px] text-zinc-500 break-all">{{ producer.producer_id }}</span>
                    </div>
                    <div v-for="stat in (producer.stats ?? [])" :key="`${producer.producer_id}-${stat.ssrc}-${stat.rid}`" class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-zinc-400">
                      <span>{{ stat.mime_type || stat.kind || '—' }}</span>
                      <span>bitrate: <span class="text-zinc-200">{{ formatKbps(stat.bitrate_kbps) }}</span></span>
                      <span>packets: <span class="text-zinc-200">{{ formatCount(stat.packet_count) }}</span></span>
                      <span>lost: <span class="text-zinc-200">{{ formatCount(stat.packets_lost) }}</span> ({{ formatPercent((stat.fraction_lost || 0) * 100) }})</span>
                      <span>jitter: <span class="text-zinc-200">{{ stat.jitter ?? '—' }}</span></span>
                      <span>RTT: <span class="text-zinc-200">{{ stat.round_trip_time ?? '—' }}</span></span>
                      <span>score: <span class="text-zinc-200">{{ stat.score ?? '—' }}</span></span>
                    </div>
                  </div>
                  <div v-for="consumer in (participant.server?.consumers ?? [])" :key="consumer.consumer_id" class="mt-2 rounded-md border border-white/5 bg-zinc-900/60 p-2.5 text-[11px]">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300">Consumer {{ consumer.kind }}</span>
                      <span v-if="consumer.source" class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">{{ consumer.source }}</span>
                      <span v-if="consumer.paused" class="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">paused</span>
                      <span v-if="consumer.producer_paused" class="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">producer paused</span>
                      <span class="font-mono text-[10px] text-zinc-500 break-all">{{ consumer.consumer_id }}</span>
                    </div>
                    <div v-for="stat in (consumer.stats ?? [])" :key="`${consumer.consumer_id}-${stat.ssrc}-${stat.rid}`" class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-zinc-400">
                      <span>{{ stat.mime_type || stat.kind || '—' }}</span>
                      <span>bitrate: <span class="text-zinc-200">{{ formatKbps(stat.bitrate_kbps) }}</span></span>
                      <span>packets: <span class="text-zinc-200">{{ formatCount(stat.packet_count) }}</span></span>
                      <span>lost: <span class="text-zinc-200">{{ formatCount(stat.packets_lost) }}</span></span>
                      <span>score: <span class="text-zinc-200">{{ stat.score ?? '—' }}</span></span>
                    </div>
                  </div>
                </section>
              </div>

              <section class="mt-3 rounded-lg border border-white/5 bg-zinc-950/60 p-3">
                <h4 class="text-[10px] font-bold uppercase tracking-widest text-zinc-500">Client reported transports</h4>
                <div v-if="(participant.client?.transports ?? []).length === 0" class="mt-2 text-xs text-zinc-500">Waiting for client stats report...</div>
                <div v-for="transport in (participant.client?.transports ?? [])" :key="`${transport.direction}-${transport.transport_id}`" class="mt-2 rounded-md border border-white/5 bg-zinc-900/60 p-2.5 text-[11px]">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-zinc-300">{{ transport.direction }}</span>
                    <span class="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold" :class="stateBadgeClass(transport.connection_state)">conn {{ transport.connection_state || 'unknown' }}</span>
                    <span class="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold" :class="stateBadgeClass(transport.dtls_state)">DTLS {{ transport.dtls_state || '—' }}</span>
                    <span class="rounded-full border px-1.5 py-0.5 text-[10px] font-semibold" :class="stateBadgeClass(transport.ice_state)">ICE {{ transport.ice_state || '—' }}</span>
                    <span class="rounded-full border border-white/10 bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">gather {{ transport.ice_gathering_state || '—' }}</span>
                    <span class="font-mono text-[10px] text-zinc-500 break-all">{{ transport.transport_id }}</span>
                  </div>
                  <div class="mt-1.5 grid gap-x-3 gap-y-0.5 text-zinc-400 sm:grid-cols-2">
                    <span>Selected pair: <span class="text-zinc-200">{{ pairLabel(transport.selected_candidate_pair) }}</span></span>
                    <span>Pair state: <span class="text-zinc-200">{{ transport.selected_candidate_pair?.state || '—' }}</span> · RTT <span class="text-zinc-200">{{ formatMs(transport.selected_candidate_pair?.current_round_trip_time_ms) }}</span></span>
                    <span>Out: <span class="text-zinc-200">{{ formatKbps(transport.out_bitrate_kbps) }}</span> ({{ formatBytes(transport.bytes_sent) }}, {{ formatCount(transport.packets_sent) }} pkts)</span>
                    <span>In: <span class="text-zinc-200">{{ formatKbps(transport.in_bitrate_kbps) }}</span> ({{ formatBytes(transport.bytes_received) }}, {{ formatCount(transport.packets_received) }} pkts)</span>
                    <span>Local candidates: <span class="text-zinc-200">{{ (transport.local_candidates ?? []).length }}</span></span>
                    <span>Remote candidates: <span class="text-zinc-200">{{ (transport.remote_candidates ?? []).length }}</span></span>
                  </div>
                  <div v-if="(transport.local_candidates ?? []).length || (transport.remote_candidates ?? []).length" class="mt-1 flex flex-wrap gap-1">
                    <span v-for="(candidate, candidateIndex) in (transport.local_candidates ?? [])" :key="`local-${candidateIndex}`" class="rounded border border-white/5 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      L: {{ candidateLabel(candidate) }}
                    </span>
                    <span v-for="(candidate, candidateIndex) in (transport.remote_candidates ?? [])" :key="`remote-${candidateIndex}`" class="rounded border border-white/5 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      R: {{ candidateLabel(candidate) }}
                    </span>
                  </div>
                  <div v-if="(transport.streams ?? []).length" class="mt-2 overflow-x-auto">
                    <table class="w-full min-w-[560px] border-collapse text-left text-[10px]">
                      <thead class="text-zinc-500">
                        <tr>
                          <th class="py-1 pr-2 font-semibold">Stream</th>
                          <th class="py-1 pr-2 font-semibold">Codec</th>
                          <th class="py-1 pr-2 font-semibold">Bitrate</th>
                          <th class="py-1 pr-2 font-semibold">Packets / Lost</th>
                          <th class="py-1 pr-2 font-semibold">Jitter / Level</th>
                          <th class="py-1 pr-2 font-semibold">Video</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="(stream, streamIndex) in transport.streams" :key="`${stream.direction}-${stream.ssrc}-${stream.mid}-${streamIndex}`" class="border-t border-white/5 text-zinc-300">
                          <td class="py-1 pr-2">{{ stream.kind }} / {{ stream.direction }}</td>
                          <td class="py-1 pr-2">{{ stream.codec || '—' }}</td>
                          <td class="py-1 pr-2">{{ formatKbps(stream.bitrate_kbps) }}</td>
                          <td class="py-1 pr-2">{{ formatCount(stream.packets) }} / {{ formatCount(stream.packets_lost) }} ({{ formatPercent(stream.packet_loss_percent) }})</td>
                          <td class="py-1 pr-2">
                            {{ formatMs(stream.jitter_ms) }}
                            <span v-if="stream.audio_level !== null && stream.audio_level !== undefined"> · level {{ Number(stream.audio_level).toFixed(3) }}</span>
                          </td>
                          <td class="py-1 pr-2">
                            <template v-if="stream.frame_width && stream.frame_height">
                              {{ stream.frame_width }}×{{ stream.frame_height }} @ {{ stream.frames_per_second ?? '—' }} fps
                            </template>
                            <template v-else>—</template>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            </article>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
