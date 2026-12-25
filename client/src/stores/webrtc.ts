import { defineStore } from 'pinia';
import { computed, ref, shallowReactive, shallowRef, watch, watchEffect } from 'vue';
import { createMediaPublication, type MediaSourceType } from '../utils/mediaPublication';
import { Device } from 'mediasoup-client';
import { useChatStore } from './chat';
import { onServerEvent } from './serverEvents';
import { useDriveCameraShare } from '../composables/useDriveCameraShare';
import {
  applyVoiceCameraTrackPreference,
  DEFAULT_CAMERA_STREAM_PREFERENCE,
  getAdaptiveVideoMaxBitrate,
  getCameraResolutionOptions,
  getDriveCameraCaptureConstraints,
  getDriveCameraSimulcastProducerOptions,
  getVoiceCameraCaptureConstraints,
  getVoiceCameraResolutionShortSide,
  getVoiceCameraSimulcastProducerOptions,
  type CameraStreamFps,
  type CameraStreamPreference,
  type CameraStreamResolution
} from '../utils/driveCamera';
import {
  applyVideoProducerActiveLayers,
  applyVideoProducerEncodingPlan,
  buildSimulcastPlan,
  normalizeActiveSpatialLayers,
  normalizeSimulcastVideoInfo,
  produceVideoWithSimulcast,
  type SimulcastPlan, type VideoProducerOptions
} from '../utils/videoSimulcast';
import { pickVideoCodec, rateVideoCodec, receivableRtpCapabilities } from '../utils/videoCodecs';
import { AdaptiveVideoQualityController } from '../utils/adaptiveVideoQuality';
import { getRegisteredVideoElements, videoViewport, visibleVideoTiles } from '../utils/videoPlaybackQuality';
import {
  DEFAULT_SCREEN_STREAM_PREFERENCE,
  SCREEN_RESOLUTION_TARGET_HEIGHT,
  normalizeScreenStreamPreferenceForSource,
  type ScreenStreamFps,
  type ScreenStreamResolution,
  type ScreenStreamPreference
} from '../utils/screenShare';
import { useWakeLock } from '../composables/useWakeLock';
import type { Meter, Microphone } from '../audio/AudioProcessingPipeline';
import { loadSettings, settingsKey } from '../audio/voiceSettings';
import { applyElementVolume } from '../utils/audioVolume';
import { microphoneBitrate, microphoneProducerOptions, setMicrophoneBitrate } from '../utils/microphoneBitrate';
import { duckVolume, joinDetails, prioritySpeakers, voiceGate } from '../utils/voiceGate';
import speakingDetectorProcessorSource from '../audio/speakingDetectorProcessor.js?raw';
import {
  attachTransportDebugLogging,
  collectTransportAnalytics,
  isWebrtcDebugEnabled,
  maskIceServersForLog,
  transportDebugStates,
  webrtcError,
  webrtcLog,
  webrtcWarn,
  type StatsPreviousSamples
} from '../utils/webrtcDiagnostics';
import {
  collectTransportAnalyticsAsync,
  resetTransportAnalyticsWorker
} from '../utils/webrtcStatsWorkerClient';

type AudioElementWithSinkId = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

const SCREEN_AUDIO_BITRATE_BPS = 384_000;

const resolveMediaSource = (source: unknown, kind?: unknown): MediaSourceType => {
  if (source === 'screen' && kind === 'audio') return 'screen-audio';
  if (source === 'mic' || source === 'screen' || source === 'screen-audio' || source === 'camera') {
    return source;
  }
  return kind === 'audio' ? 'mic' : 'camera';
};

const isScreenAudioSource = (source: unknown, kind?: unknown): boolean =>
  resolveMediaSource(source, kind) === 'screen-audio';

const isChromiumEngine = (): boolean =>
  typeof navigator !== 'undefined' && /Chrome|Chromium|Edg\//.test(navigator.userAgent);

const isDisplayAudioStartupFailure = (error: unknown): boolean => {
  const domError = error as DOMException | undefined;
  const name = domError?.name || '';
  const message = domError?.message || String(error || '');
  return name === 'NotReadableError' || /could not start audio source|audio source|not readable/i.test(message);
};

// 4K/high-FPS streams accumulate playout delay when the receiver's adaptive jitter buffer grows.
// Ask Chrome for its minimum safe buffering on remote video so latency does not drift upward;
// browsers without the hint simply keep their defaults.
const applyLowLatencyVideoReceiveHints = (consumer: any) => {
  if (!consumer || consumer.kind !== 'video') return;
  const receiver = consumer.rtpReceiver as Record<string, unknown> | undefined;
  if (!receiver) return;
  try {
    if ('jitterBufferTarget' in receiver) {
      receiver.jitterBufferTarget = 0;
    } else if ('playoutDelayHint' in receiver) {
      receiver.playoutDelayHint = 0;
    }
  } catch (_error) {
    // Receiver hint unsupported or not ready yet; keep browser defaults.
  }
};
type ScreenStreamVolumePreference = {
  volume: number;
  muted: boolean;
  lastNonZeroVolume: number;
};

type VoiceParticipantVolumePreference = {
  volume: number;
  muted: boolean;
  lastNonZeroVolume: number;
};

const DEFAULT_SCREEN_STREAM_VOLUME_PREFERENCE: ScreenStreamVolumePreference = {
  volume: 1,
  muted: false,
  lastNonZeroVolume: 1
};

const DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE: VoiceParticipantVolumePreference = {
  volume: 1,
  muted: false,
  lastNonZeroVolume: 1
};

const SCREENSHARE_NOTIFICATION_SOUND_DEBOUNCE_MS = 1000;
const VOICE_RECOVERY_COOLDOWN_MS = 15000;

const scheduleVoiceTimer = (callback: () => void, delay: number): ReturnType<typeof setTimeout> =>
  typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout(callback, delay)
    : globalThis.setTimeout(callback, delay);

const cancelVoiceTimer = (timer: ReturnType<typeof setTimeout>) => {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(timer);
  } else {
    globalThis.clearTimeout(timer);
  }
};

const speakingWorkletLoadCache = new WeakMap<AudioContext, Promise<boolean>>();

const isAudioContextClosed = (context: AudioContext) => context.state === 'closed';

const loadSpeakingDetectorWorklet = (context: AudioContext): Promise<boolean> => {
  const cached = speakingWorkletLoadCache.get(context);
  if (cached) return cached;

  const loadPromise = (async () => {
    try {
      if (
        typeof AudioWorkletNode === 'undefined'
        || !context.audioWorklet
        || typeof context.audioWorklet.addModule !== 'function'
      ) {
        return false;
      }
      const blob = new Blob([speakingDetectorProcessorSource], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        await context.audioWorklet.addModule(url);
        return true;
      } finally {
        try {
          URL.revokeObjectURL(url);
        } catch (_revokeError) {
          // no-op
        }
      }
    } catch (_error) {
      return false;
    }
  })();

  speakingWorkletLoadCache.set(context, loadPromise);
  return loadPromise;
};

type SpeakingDetectorMode = 'pending' | 'worklet' | 'analyser';

type SpeakingDetectorEntry = {
  userId: string;
  isLocal: boolean;
  mode: SpeakingDetectorMode;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode | null;
  dataArray: Uint8Array<ArrayBuffer> | null;
  workletNode: AudioWorkletNode | null;
  gainNode: GainNode | null;
  lastAboveThresholdAt: number;
  isSpeaking: boolean;
};

export const useWebRtcStore = defineStore('webrtc', () => {
  const chatStore = useChatStore();
  let lastScreenshareNotificationSoundAt = 0;

  const mergeParticipantWithKnownUser = (participant: any) => {
    if (!participant?.id) {
      return participant;
    }

    const knownUser = chatStore.users.find((user) => user.id === participant.id);
    if (!knownUser) {
      return participant;
    }

    return {
      ...knownUser,
      ...participant,
      avatar_url: knownUser.avatar_url ?? participant.avatar_url ?? null,
      driver_avatar_url: knownUser.driver_avatar_url ?? participant.driver_avatar_url ?? null
    };
  };

  const normalizeParticipants = (participants: any[] | null | undefined) => {
    if (!Array.isArray(participants)) {
      return [];
    }

    return participants.map((participant) => mergeParticipantWithKnownUser(participant));
  };
  
  const device = shallowRef<Device | null>(null);
  const sendTransport = shallowRef<any | null>(null);
  const recvTransport = shallowRef<any | null>(null);
  const producer = shallowRef<any | null>(null);
  const screenProducer = shallowRef<any | null>(null);
  const screenAudioProducer = shallowRef<any | null>(null);
  const screenShareStream = shallowRef<MediaStream | null>(null);
  const screenShareError = ref<string | null>(null);
  const cameraReceivingEnabled = ref(false);
  const consumers = shallowRef<Map<string, any>>(new Map());
  
  const activeVoiceChannelId = ref<string | null>(null);
  const isDriveChannel = computed(() => chatStore.channels.some(
    (channel) => channel.id === activeVoiceChannelId.value && channel.type === 'drive'
  ));
  const lastActiveVoiceChannelId = ref<string | null>(null);
  const micBitrate = computed(() => microphoneBitrate(chatStore.channels.find(({ id }) => id === activeVoiceChannelId.value)));
  const canShareCamera = computed(() => chatStore.canInChannel(activeVoiceChannelId.value, 'stream_video'));
  const canShareScreen = computed(() => chatStore.canInChannel(activeVoiceChannelId.value, 'share_screen'));
  let voiceRejoinTimer: ReturnType<typeof setTimeout> | null = null;
  let voiceRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastVoiceRecoveryAt: number | null = null;
  const voiceTransportStates = new WeakMap<any, string>();
  /** Lets the server see that a rejoin comes from this app, not from another tab. */
  const voiceSessionId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const voiceParticipants = ref<any[]>([]);
  const channelParticipants = ref<Map<string, any[]>>(new Map());
  const callStartedAt = ref<Map<string, number>>(new Map());
  const getCallStartedAt = (channelId: string): number | null => callStartedAt.value.get(channelId) ?? null;
  const localStream = shallowRef<MediaStream | null>(null);
  const remoteStreams = shallowRef<Map<string, MediaStream>>(new Map());
  const audioElements = new Map<string, HTMLAudioElement>();
  
  const producerToUser = new Map<string, string>();
  const producerToSource = new Map<string, MediaSourceType>();
  const consumerToProducer = new Map<string, string>();
  const screenShareNotificationProducerIds = new Set<string>();
  const cameraProducersPendingSubscription = new Set<string>();
  const pendingConsumerProducerIds = new Set<string>();
  const adaptiveVideoControllers = new Map<string, AdaptiveVideoQualityController>();
  const adaptivePlaybackSamples = new Map<HTMLVideoElement, { trackId: string; total: number; dropped: number }>();
  let lastAdaptiveEvaluationAt = 0;
  const desiredProducerActiveLayers = new Map<string, number[]>();
  const producerActiveLayerQueues = new Map<string, Promise<void>>();
  const screenNativeResolution = new Map<string, { width: number; height: number }>();
  const userScreenStreams = shallowRef<Map<string, MediaStream>>(new Map());
  const userCameraStreams = shallowRef<Map<string, MediaStream>>(new Map());
  type RemoteOffer = { id: string; userId: string; source: MediaSourceType; placeholder?: MediaStream; requested: boolean; producerId?: string; failed?: boolean };
  const offers = shallowReactive(new Map<string, RemoteOffer>());
  // Keep the tile mounted while its producer sleeps, so visibility can wake it again.
  const listedStreams = (source: 'screen' | 'camera') => computed(() => {
    const streams = new Map(source === 'screen' ? userScreenStreams.value : userCameraStreams.value);
    for (const offer of offers.values()) {
      if (offer.source === source && offer.placeholder && !streams.has(offer.userId)) streams.set(offer.userId, offer.placeholder);
    }
    return streams;
  });
  const screenStreamMuteState = ref<Map<string, boolean>>(new Map());
  const screenStreamPreferenceState = ref<Map<string, ScreenStreamPreference>>(new Map());
  const cameraStreamPreferenceState = ref<Map<string, CameraStreamPreference>>(new Map());
  const cameraResolutions = shallowRef(getCameraResolutionOptions());
  const screenStreamVolumeState = ref<Map<string, number>>(new Map());
  const screenStreamLastNonZeroVolumeState = ref<Map<string, number>>(new Map());
  const voiceParticipantMuteState = ref<Map<string, boolean>>(new Map());
  const voiceParticipantVolumeState = ref<Map<string, number>>(new Map());
  const voiceParticipantLastNonZeroVolumeState = ref<Map<string, number>>(new Map());
  const screenAudioConsumersByUser = new Map<string, Set<string>>();
  const voiceAudioConsumersByUser = new Map<string, Set<string>>();

  const closeConsumer = (consumerId: string, _reason: string) => {
    adaptiveVideoControllers.delete(consumerId);
    const producerId = consumerToProducer.get(consumerId);
    const source = producerId ? producerToSource.get(producerId) : null;
    const userId = producerId ? producerToUser.get(producerId) : null;

    const consumer = consumers.value.get(consumerId);
    if (consumer) {
      if (activeVoiceChannelId.value) {
        chatStore.send('close_consumer', {
          channel_id: activeVoiceChannelId.value,
          consumer_id: consumerId
        });
      }
      try {
        consumer.close();
      } catch (_e) {
        // no-op
      }
      consumers.value.delete(consumerId);
    }

    removeSpeakingDetector(consumerId);
    remoteStreams.value.delete(consumerId);

    const audio = audioElements.get(consumerId);
    if (audio) {
      audio.pause();
      audio.srcObject = null;
      audioElements.delete(consumerId);
    }

    if (isScreenAudioSource(source) && userId) {
      const consumerIds = screenAudioConsumersByUser.get(userId);
      if (consumerIds) {
        consumerIds.delete(consumerId);
        if (consumerIds.size === 0) {
          screenAudioConsumersByUser.delete(userId);
        }
      }
    }

    if (source === 'mic' && userId) {
      const consumerIds = voiceAudioConsumersByUser.get(userId);
      if (consumerIds) {
        consumerIds.delete(consumerId);
        if (consumerIds.size === 0) {
          voiceAudioConsumersByUser.delete(userId);
        }
      }
    }

    consumerToProducer.delete(consumerId);
  };

  const playScreenShareNotificationSound = () => {
    if (isDeafened.value) {
      return;
    }

    const now = Date.now();
    if (now - lastScreenshareNotificationSoundAt < SCREENSHARE_NOTIFICATION_SOUND_DEBOUNCE_MS) {
      return;
    }
    lastScreenshareNotificationSoundAt = now;

    const audio = new Audio('/wav/screenshare.mp3');
    audio.volume = 0.7;
    void audio.play().catch(() => {});
  };

  const getScreenStreamPreference = (userId: string): ScreenStreamPreference => {
    return screenStreamPreferenceState.value.get(userId) || DEFAULT_SCREEN_STREAM_PREFERENCE;
  };

  const getScreenStreamFps = (userId: string): ScreenStreamFps => {
    return getScreenStreamPreference(userId).fps;
  };

  const getScreenStreamResolution = (userId: string): ScreenStreamResolution => {
    return getScreenStreamPreference(userId).resolution;
  };

  const getCameraStreamPreference = (userId: string): CameraStreamPreference => {
    return cameraStreamPreferenceState.value.get(userId) || DEFAULT_CAMERA_STREAM_PREFERENCE;
  };

  const getCameraStreamFps = (userId: string): CameraStreamFps => {
    return getCameraStreamPreference(userId).fps;
  };

  const getCameraStreamResolution = (userId: string): CameraStreamResolution => {
    return getCameraStreamPreference(userId).resolution;
  };

  const isScreenStreamMuted = (userId: string) => {
    return screenStreamMuteState.value.get(userId) === true;
  };

  const getScreenStreamVolume = (userId: string) => {
    return screenStreamVolumeState.value.get(userId) ?? DEFAULT_SCREEN_STREAM_VOLUME_PREFERENCE.volume;
  };

  const getScreenStreamLastNonZeroVolume = (userId: string) => {
    return screenStreamLastNonZeroVolumeState.value.get(userId) ?? DEFAULT_SCREEN_STREAM_VOLUME_PREFERENCE.lastNonZeroVolume;
  };

  const clampScreenStreamVolume = (volume: number) => {
    if (!Number.isFinite(volume)) return DEFAULT_SCREEN_STREAM_VOLUME_PREFERENCE.volume;
    return Math.min(1, Math.max(0, volume));
  };

  const applyScreenStreamAudioState = (userId: string) => {
    const volume = getScreenStreamVolume(userId);
    const muted = isDeafened.value || isScreenStreamMuted(userId) || volume <= 0;
    const effectiveVolume = (outputVolume.value / 100) * volume;

    const consumerIds = screenAudioConsumersByUser.get(userId);
    if (!consumerIds) {
      return;
    }

    for (const consumerId of consumerIds) {
      const audio = audioElements.get(consumerId);
      if (audio) applyElementVolume(audio, effectiveVolume, muted);
    }
  };

  const isVoiceParticipantMuted = (userId: string) => {
    return voiceParticipantMuteState.value.get(userId) === true;
  };

  const getVoiceParticipantVolume = (userId: string) => {
    return voiceParticipantVolumeState.value.get(userId) ?? DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE.volume;
  };

  const getVoiceParticipantLastNonZeroVolume = (userId: string) => {
    return voiceParticipantLastNonZeroVolumeState.value.get(userId) ?? DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE.lastNonZeroVolume;
  };

  const clampVoiceParticipantVolume = (volume: number) => {
    if (!Number.isFinite(volume)) return DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE.volume;
    return Math.min(2, Math.max(0, volume));
  };

  const applyVoiceParticipantAudioState = (userId: string) => {
    const volume = getVoiceParticipantVolume(userId);
    const muted = isDeafened.value || isVoiceParticipantMuted(userId) || volume <= 0;
    const effectiveVolume = duckVolume(userId, (outputVolume.value / 100) * volume);

    const consumerIds = voiceAudioConsumersByUser.get(userId);
    if (!consumerIds) {
      return;
    }

    for (const consumerId of consumerIds) {
      const audio = audioElements.get(consumerId);
      if (audio) applyElementVolume(audio, effectiveVolume, muted);
    }
  };

  const applyAllRemoteAudioState = () => {
    for (const userId of screenAudioConsumersByUser.keys()) {
      applyScreenStreamAudioState(userId);
    }

    for (const userId of voiceAudioConsumersByUser.keys()) {
      applyVoiceParticipantAudioState(userId);
    }

    for (const [consumerId, audio] of audioElements.entries()) {
      const producerId = consumerToProducer.get(consumerId);
      const userId = producerId ? producerToUser.get(producerId) : null;
      const source = producerId ? producerToSource.get(producerId) : null;
      if ((source === 'screen' || source === 'screen-audio' || source === 'mic') && userId) continue;
      applyElementVolume(audio, outputVolume.value / 100, isDeafened.value);
    }
  };

  const setVoiceParticipantVolume = (userId: string, volume: number) => {
    const clampedVolume = clampVoiceParticipantVolume(volume);

    if (clampedVolume === DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE.volume) {
      voiceParticipantVolumeState.value.delete(userId);
    } else {
      voiceParticipantVolumeState.value.set(userId, clampedVolume);
    }
    voiceParticipantVolumeState.value = new Map(voiceParticipantVolumeState.value);

    if (clampedVolume > 0) {
      voiceParticipantLastNonZeroVolumeState.value.set(userId, clampedVolume);
      voiceParticipantLastNonZeroVolumeState.value = new Map(voiceParticipantLastNonZeroVolumeState.value);
      if (isVoiceParticipantMuted(userId)) {
        voiceParticipantMuteState.value.delete(userId);
        voiceParticipantMuteState.value = new Map(voiceParticipantMuteState.value);
      }
    } else if (!isVoiceParticipantMuted(userId)) {
      voiceParticipantMuteState.value.set(userId, true);
      voiceParticipantMuteState.value = new Map(voiceParticipantMuteState.value);
    }

    applyVoiceParticipantAudioState(userId);
  };

  const setVoiceParticipantMuted = (userId: string, isMuted: boolean) => {
    if (isMuted) {
      voiceParticipantMuteState.value.set(userId, true);
      const currentVolume = getVoiceParticipantVolume(userId);
      if (currentVolume > 0) {
        voiceParticipantLastNonZeroVolumeState.value.set(userId, currentVolume);
        voiceParticipantLastNonZeroVolumeState.value = new Map(voiceParticipantLastNonZeroVolumeState.value);
      }
    } else {
      voiceParticipantMuteState.value.delete(userId);
      if (getVoiceParticipantVolume(userId) <= 0) {
        const restoredVolume = getVoiceParticipantLastNonZeroVolume(userId);
        if (restoredVolume === DEFAULT_VOICE_PARTICIPANT_VOLUME_PREFERENCE.volume) {
          voiceParticipantVolumeState.value.delete(userId);
        } else {
          voiceParticipantVolumeState.value.set(userId, restoredVolume);
        }
        voiceParticipantVolumeState.value = new Map(voiceParticipantVolumeState.value);
      }
    }
    voiceParticipantMuteState.value = new Map(voiceParticipantMuteState.value);
    applyVoiceParticipantAudioState(userId);
  };

  const setScreenStreamVolume = (userId: string, volume: number) => {
    const clampedVolume = clampScreenStreamVolume(volume);

    if (clampedVolume >= 1) {
      screenStreamVolumeState.value.delete(userId);
    } else {
      screenStreamVolumeState.value.set(userId, clampedVolume);
    }
    screenStreamVolumeState.value = new Map(screenStreamVolumeState.value);

    if (clampedVolume > 0) {
      screenStreamLastNonZeroVolumeState.value.set(userId, clampedVolume);
      screenStreamLastNonZeroVolumeState.value = new Map(screenStreamLastNonZeroVolumeState.value);
      if (isScreenStreamMuted(userId)) {
        screenStreamMuteState.value.delete(userId);
        screenStreamMuteState.value = new Map(screenStreamMuteState.value);
      }
    } else {
      if (!isScreenStreamMuted(userId)) {
        screenStreamMuteState.value.set(userId, true);
        screenStreamMuteState.value = new Map(screenStreamMuteState.value);
      }
    }

    applyScreenStreamAudioState(userId);
  };

  const setScreenStreamMuted = (userId: string, isMuted: boolean) => {
    if (isMuted) {
      screenStreamMuteState.value.set(userId, true);
      const currentVolume = getScreenStreamVolume(userId);
      if (currentVolume > 0) {
        screenStreamLastNonZeroVolumeState.value.set(userId, currentVolume);
        screenStreamLastNonZeroVolumeState.value = new Map(screenStreamLastNonZeroVolumeState.value);
      }
    } else {
      screenStreamMuteState.value.delete(userId);
      if (getScreenStreamVolume(userId) <= 0) {
        const restoredVolume = getScreenStreamLastNonZeroVolume(userId);
        if (restoredVolume >= 1) {
          screenStreamVolumeState.value.delete(userId);
        } else {
          screenStreamVolumeState.value.set(userId, restoredVolume);
        }
        screenStreamVolumeState.value = new Map(screenStreamVolumeState.value);
      }
    }
    screenStreamMuteState.value = new Map(screenStreamMuteState.value);
    applyScreenStreamAudioState(userId);
  };

  const getResolutionTarget = (resolution: ScreenStreamResolution, sourceAspectRatio: number) => {
    if (resolution === 'source') {
      return null;
    }

    const targetHeight = SCREEN_RESOLUTION_TARGET_HEIGHT[resolution];
    const targetWidth = Math.max(1, Math.round(targetHeight * sourceAspectRatio));

    return {
      width: targetWidth,
      height: targetHeight
    };
  };

  const applyScreenTrackPreference = async (track: MediaStreamTrack, preference: ScreenStreamPreference) => {
    const settings = track.getSettings();
    const sourceWidth = settings.width || 1920;
    const sourceHeight = settings.height || 1080;
    const sourceAspectRatio = sourceHeight > 0 ? sourceWidth / sourceHeight : 16 / 9;

    const resolutionTarget = getResolutionTarget(preference.resolution, sourceAspectRatio);
    const preferredConstraints: MediaTrackConstraints = {
      frameRate: {
        ideal: preference.fps,
        max: preference.fps
      }
    };

    if (resolutionTarget) {
      preferredConstraints.width = {
        ideal: resolutionTarget.width,
        max: resolutionTarget.width
      };
      preferredConstraints.height = {
        ideal: resolutionTarget.height,
        max: resolutionTarget.height
      };
    }

    try {
      await track.applyConstraints(preferredConstraints);
      return;
    } catch (_error) {
      // Retry with FPS-only constraints below.
    }

    try {
      await track.applyConstraints({
        frameRate: {
          ideal: preference.fps,
          max: preference.fps
        }
      });
      return;
    } catch (_error) {
      // Retry with unconstrained track below.
    }

    try {
      await track.applyConstraints({});
    } catch (_error) {
      // Track cannot change constraints; keep the current capture quality.
    }
  };

  const applyScreenContentHint = (track: MediaStreamTrack, preference: ScreenStreamPreference) => {
    try {
      // 'detail' makes the browser drop frames, down to a few per second, whenever a game keeps the
      // machine busy; 'motion' lowers the resolution instead. Only 15 FPS shares are about text.
      track.contentHint = preference.fps >= 30 ? 'motion' : 'detail';
    } catch (_error) {
      // contentHint is only a hint; ignore unsupported browsers.
    }
  };

  let screenPlanSize = '';
  const getScreenSize = (track: MediaStreamTrack) => {
    const { width, height } = track.getSettings();
    return { width: width || 1920, height: height || 1080 };
  };

  const getScreenSimulcastPlan = (track: MediaStreamTrack, preference: ScreenStreamPreference): SimulcastPlan => {
    const { width, height } = getScreenSize(track);
    screenPlanSize = `${width}x${height}`;
    return buildSimulcastPlan({
      source: 'screen',
      width,
      height,
      frameRate: preference.fps,
      maxBitrate: getAdaptiveVideoMaxBitrate(width, height, preference.fps)
    });
  };

  const broadcastProducerSimulcastUpdate = (producerId: string, plan: SimulcastPlan) => {
    const channelId = activeVoiceChannelId.value;
    if (!channelId || !producerId) return;
    chatStore.send('update_producer_simulcast', {
      channel_id: channelId,
      producer_id: producerId,
      simulcast: plan.simulcast
    });
  };

  const updateScreenProducerEncoding = async (track: MediaStreamTrack, preference: ScreenStreamPreference) => {
    const activeProducer = screenProducer.value?.live;
    if (!activeProducer) return;
    const plan = getScreenSimulcastPlan(track, preference);
    const updated = await applyVideoProducerEncodingPlan(activeProducer, plan);
    if (updated) {
      broadcastProducerSimulcastUpdate(activeProducer.id, plan);
    } else {
      webrtcWarn('simulcast', 'Failed to update screen simulcast encodings', {
        producerId: activeProducer.id ?? null,
        resolution: preference.resolution,
        fps: preference.fps
      });
    }
  };

  // A shared window can change size, such as a game leaving its launcher. Viewers pick layers by
  // the announced sizes, and the bitrate limit depends on them too.
  const syncScreenSize = async () => {
    const track = screenShareStream.value?.getVideoTracks()[0];
    if (!track || !screenProducer.value?.live) return;
    const { width, height } = getScreenSize(track);
    if (`${width}x${height}` === screenPlanSize) return;
    await updateScreenProducerEncoding(track, getScreenStreamPreference(chatStore.currentUser?.id || ''));
  };

  const getScreenNativeResolution = (userId: string): { width: number; height: number } | null => {
    const native = screenNativeResolution.get(userId);
    if (native) return native;
    const settings = userScreenStreams.value.get(userId)?.getVideoTracks()[0]?.getSettings?.();
    if (settings?.width && settings?.height) {
      return { width: settings.width, height: settings.height };
    }
    return null;
  };

  const setScreenStreamPreference = async (
    userId: string,
    updates: Partial<ScreenStreamPreference>
  ) => {
    const currentPreference = getScreenStreamPreference(userId);
    const requestedPreference: ScreenStreamPreference = {
      fps: updates.fps ?? currentPreference.fps,
      resolution: updates.resolution ?? currentPreference.resolution
    };
    const nativeResolution = screenNativeResolution.get(userId);
    const nextPreference = nativeResolution
      ? normalizeScreenStreamPreferenceForSource(requestedPreference, nativeResolution.height)
      : requestedPreference;

    screenStreamPreferenceState.value.set(userId, nextPreference);
    screenStreamPreferenceState.value = new Map(screenStreamPreferenceState.value);

    const localUserId = chatStore.currentUser?.id;
    if (localUserId !== userId) {
      return;
    }

    const localScreenTrack = screenShareStream.value?.getVideoTracks()[0] || null;
    if (!localScreenTrack) {
      return;
    }

    await applyScreenTrackPreference(localScreenTrack, nextPreference);
    applyScreenContentHint(localScreenTrack, nextPreference);
    await updateScreenProducerEncoding(localScreenTrack, nextPreference);
  };

  const setScreenStreamFps = async (userId: string, fps: ScreenStreamFps) => {
    await setScreenStreamPreference(userId, { fps });
  };

  const setScreenStreamResolution = async (userId: string, resolution: ScreenStreamResolution) => {
    await setScreenStreamPreference(userId, { resolution });
  };

  const setUserScreenStream = (userId: string, stream: MediaStream) => {
    userScreenStreams.value.set(userId, stream);
    userScreenStreams.value = new Map(userScreenStreams.value);
  };

  const deleteUserScreenStream = (userId: string) => {
    screenNativeResolution.delete(userId);
    if (!userScreenStreams.value.has(userId)) return;
    userScreenStreams.value.delete(userId);
    userScreenStreams.value = new Map(userScreenStreams.value);
  };

  const setUserCameraStream = (userId: string, stream: MediaStream) => {
    userCameraStreams.value.set(userId, stream);
    userCameraStreams.value = new Map(userCameraStreams.value);
  };

  const deleteUserCameraStream = (userId: string) => {
    if (!userCameraStreams.value.has(userId)) return;
    userCameraStreams.value.delete(userId);
    userCameraStreams.value = new Map(userCameraStreams.value);
  };

  const cleanupScreenShareProducer = () => {
    if (screenProducer.value) {
      try {
        screenProducer.value.close();
      } catch (_e) {
        // no-op
      }
      screenProducer.value = null;
    }

    if (screenAudioProducer.value) {
      try {
        screenAudioProducer.value.close();
      } catch (_e) {
        // no-op
      }
      screenAudioProducer.value = null;
    }

    if (screenShareStream.value) {
      screenShareStream.value.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_e) {
          // no-op
        }
      });
      screenShareStream.value = null;
    }

    const localUserId = chatStore.currentUser?.id;
    if (localUserId) {
      screenNativeResolution.delete(localUserId);
      if (userScreenStreams.value.has(localUserId)) {
        deleteUserScreenStream(localUserId);
      }
    }
  };

  const removeUserScreenByProducer = (producerId: string) => {
    const source = producerToSource.get(producerId);
    if (source !== 'screen') return;

    const userId = producerToUser.get(producerId);
    if (!userId) return;

    let hasAnotherScreenProducer = false;
    for (const [otherProducerId, otherUserId] of producerToUser.entries()) {
      if (otherProducerId !== producerId && otherUserId === userId && producerToSource.get(otherProducerId) === 'screen') {
        hasAnotherScreenProducer = true;
        break;
      }
    }

    if (!hasAnotherScreenProducer) {
      const existing = userScreenStreams.value.get(userId);
      if (existing) {
        existing.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_e) {
            // no-op
          }
        });
      }
      deleteUserScreenStream(userId);
    }
  };

  const removeUserCameraByProducer = (producerId: string) => {
    if (producerToSource.get(producerId) !== 'camera') return;
    const userId = producerToUser.get(producerId);
    if (!userId) return;

    const hasAnotherCameraProducer = [...producerToUser.entries()].some(([otherProducerId, otherUserId]) =>
      otherProducerId !== producerId && otherUserId === userId && producerToSource.get(otherProducerId) === 'camera');
    if (hasAnotherCameraProducer) return;

    const existing = userCameraStreams.value.get(userId);
    existing?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_e) {
        // no-op
      }
    });
    deleteUserCameraStream(userId);
  };

  const setCameraReceivingEnabled = (enabled: boolean) => {
    const nextEnabled = enabled && !!activeVoiceChannelId.value && isDriveChannel.value;
    if (cameraReceivingEnabled.value === nextEnabled) return;
    cameraReceivingEnabled.value = nextEnabled;

    const channelId = activeVoiceChannelId.value;
    if (!channelId) return;
    for (const [consumerId, producerId] of consumerToProducer) {
      if (producerToSource.get(producerId) !== 'camera') continue;
      const consumer = consumers.value.get(consumerId);
      if (consumer) consumer.track.enabled = nextEnabled;
      chatStore.send(nextEnabled ? 'resume_consumer' : 'pause_consumer', {
        channel_id: channelId,
        consumer_id: consumerId
      });
    }

    if (nextEnabled && cameraProducersPendingSubscription.size > 0 && recvTransport.value) {
      chatStore.send('get_producers', { channel_id: channelId });
    }
  };

  const stopScreenShare = () => {
    screenShareError.value = null;
    cleanupScreenShareProducer();
  };

  const waitForSendTransport = async (timeoutMs: number = 4000) => {
    if (sendTransport.value) return sendTransport.value;

    const startedAt = Date.now();
    while (!sendTransport.value && activeVoiceChannelId.value && Date.now() - startedAt < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return sendTransport.value;
  };

  const {
    producer: cameraProducer,
    stream: cameraShareRawStream,
    error: cameraShareError,
    starting: cameraShareStarting,
    cameraChoices,
    chooseCamera,
    detached: cameraShareDetached,
    rotation: cameraShareRotation,
    previewing: cameraSharePreviewing,
    previewStream: cameraSharePreviewStream,
    cleanup: cleanupCameraShareProducer,
    detach: detachCameraShare,
    resume: resumeCameraShare,
    start: startCameraShare,
    stop: stopCameraShare,
    confirmRotation: confirmCameraRotation,
    cancelRotation: cancelCameraRotation,
    rotate: rotateCamera,
    applyQuality: applyCameraShareQuality
  } = useDriveCameraShare({
    getChannelId: () => activeVoiceChannelId.value,
    isDriveChannel: () => isDriveChannel.value,
    isChannelSupported: () => Boolean(activeVoiceChannelId.value) && canShareCamera.value,
    getCaptureConstraints: () => {
      if (isDriveChannel.value) return getDriveCameraCaptureConstraints();
      return getVoiceCameraCaptureConstraints(
        getCameraStreamPreference(chatStore.currentUser?.id || '')
      );
    },
    getProducerOptions: (outputTrack, captureTrack) => {
      if (isDriveChannel.value) {
        const outputSettings = outputTrack?.getSettings?.() ?? null;
        const captureSettings = captureTrack?.getSettings?.() ?? null;
        return getDriveCameraSimulcastProducerOptions(
          outputSettings?.width && outputSettings?.height ? outputSettings : captureSettings
        );
      }
      const preference = getCameraStreamPreference(chatStore.currentUser?.id || '');
      const sourceSettings = captureTrack?.getSettings?.()
        ?? outputTrack?.getSettings?.()
        ?? null;
      return getVoiceCameraSimulcastProducerOptions(preference, sourceSettings);
    },
    getPipelineOptions: () => {
      if (isDriveChannel.value) return { frameRate: 20 };
      const preference = getCameraStreamPreference(chatStore.currentUser?.id || '');
      return {
        frameRate: preference.fps,
        maxOutputSide: 0,
        maxOutputShortSide: getVoiceCameraResolutionShortSide(preference.resolution) ?? 0
      };
    },
    prepareCaptureTrack: async (track) => {
      if (isDriveChannel.value) return;
      // Read the raw camera before applying a lower preset or rotating the output.
      cameraResolutions.value = getCameraResolutionOptions(track);
      const userId = chatStore.currentUser?.id || '';
      const preference = getCameraStreamPreference(userId);
      if (!cameraResolutions.value.some(option => option.value === preference.resolution)) {
        cameraStreamPreferenceState.value.set(userId, { ...preference, resolution: 'source' });
      }
      await applyVoiceCameraTrackPreference(track, getCameraStreamPreference(userId));
    },
    publishCamera: async (transport, track, plan) => publish('camera', transport, track, plan),
    getSendTransport: () => sendTransport.value,
    getDevice: () => device.value,
    waitForSendTransport,
    getUserId: () => chatStore.currentUser?.id,
    setUserStream: setUserCameraStream,
    deleteUserStream: deleteUserCameraStream,
    send: (type, payload) => chatStore.send(type, payload)
  });

  const updateCameraProducerEncoding = async (preference: CameraStreamPreference) => {
    const activeProducer = cameraProducer.value?.live;
    if (!activeProducer || isDriveChannel.value) return;
    const captureSettings = cameraShareRawStream.value?.getVideoTracks()[0]?.getSettings?.() ?? null;
    const plan = getVoiceCameraSimulcastProducerOptions(preference, captureSettings);
    const updated = await applyVideoProducerEncodingPlan(activeProducer, plan);
    if (updated) {
      broadcastProducerSimulcastUpdate(activeProducer.id, plan);
    } else {
      webrtcWarn('simulcast', 'Failed to update camera simulcast encodings', {
        producerId: activeProducer.id ?? null,
        resolution: preference.resolution,
        fps: preference.fps
      });
    }
  };

  const findLocalVideoProducer = (producerId: string) => {
    if (screenProducer.value?.live?.id === producerId) return screenProducer.value.live;
    if (cameraProducer.value?.live?.id === producerId) return cameraProducer.value.live;
    return null;
  };

  const scheduleProducerActiveLayers = (localProducer: any) => {
    const producerId = typeof localProducer?.id === 'string' ? localProducer.id : '';
    if (!producerId) return;
    const queued = producerActiveLayerQueues.get(producerId) ?? Promise.resolve();
    let next: Promise<void>;
    next = queued.then(async () => {
      const desired = desiredProducerActiveLayers.get(producerId);
      if (!desired) return;
      if (findLocalVideoProducer(producerId) !== localProducer) return;
      const applied = await applyVideoProducerActiveLayers(localProducer, desired);
      if (applied) {
        webrtcLog('simulcast', 'applied active simulcast layers', {
          producerId,
          spatialLayers: desired
        });
      } else {
        webrtcWarn('simulcast', 'Failed to apply active simulcast layers', {
          producerId,
          spatialLayers: desired
        });
      }
    }).catch((error) => {
      webrtcWarn('simulcast', 'Failed to queue active simulcast layer update', { producerId, error });
    }).finally(() => {
      if (producerActiveLayerQueues.get(producerId) === next) {
        producerActiveLayerQueues.delete(producerId);
      }
    });
    producerActiveLayerQueues.set(producerId, next);
  };

  const handleProducerActiveLayersMessage = (producerId: string, rawSpatialLayers: unknown) => {
    if (!producerId) return;
    const activeSpatialLayers = normalizeActiveSpatialLayers(rawSpatialLayers);
    desiredProducerActiveLayers.set(producerId, activeSpatialLayers);
    const localProducer = findLocalVideoProducer(producerId);
    if (localProducer) {
      scheduleProducerActiveLayers(localProducer);
    }
  };

  function publish(source: MediaSourceType, transport: any, track: MediaStreamTrack,
    plan?: (current: MediaStreamTrack) => VideoProducerOptions) {
    if (!activeVoiceChannelId.value || transport !== sendTransport.value || transport.closed) throw new Error('Stale send transport');
    const failure = source === 'mic' ? micWarning : source === 'camera' ? cameraShareError : screenShareError;
    const sendableCodecs = () => device.value?.sendRtpCapabilities.codecs ?? [];
    const retrying = `${{ mic: 'Your microphone', camera: 'Your camera', screen: 'Your screen', 'screen-audio': 'Your screen audio' }[source]} could not be sent. Trying again…`;
    return createMediaPublication({
      channelId: activeVoiceChannelId.value, source, transport, track,
      send: (type, payload) => {
        if (transport === sendTransport.value && !transport.closed) chatStore.send(type, payload);
      },
      rateCodec: (live, codecs) => plan ? rateVideoCodec(live.rtpParameters.codecs, sendableCodecs(), codecs) : 'best',
      produce: (current, offerId, isWanted, codecs) => {
        const appData = { source, offerId };
        if (plan) return produceVideoWithSimulcast(transport, {
          track: current, appData, isWanted,
          producerOptions: { ...plan(current), codec: pickVideoCodec(sendableCodecs(), codecs), stopTracks: false }
        });
        const audio = source === 'mic' ? microphoneProducerOptions(current, micBitrate.value) : {
          track: current, encodings: [{ maxBitrate: SCREEN_AUDIO_BITRATE_BPS }],
          codecOptions: { opusStereo: true, opusMaxAverageBitrate: SCREEN_AUDIO_BITRATE_BPS }
        };
        return transport.produce({ ...audio, stopTracks: false, appData });
      },
      onStart: local => {
        if (plan) scheduleProducerActiveLayers(local);
        // The setting of the channel can have changed while this started.
        if (source === 'mic') void setMicrophoneBitrate(local, micBitrate.value);
        if (failure.value === retrying) failure.value = '';
      },
      onStop: id => desiredProducerActiveLayers.delete(id),
      onError: error => {
        console.error(`Failed to publish ${source}`, error);
        failure.value = retrying;
      }
    });
  }

  const setCameraStreamPreference = async (
    userId: string,
    updates: Partial<CameraStreamPreference>
  ) => {
    const currentPreference = getCameraStreamPreference(userId);
    const nextPreference: CameraStreamPreference = {
      fps: updates.fps ?? currentPreference.fps,
      resolution: updates.resolution ?? currentPreference.resolution
    };

    cameraStreamPreferenceState.value.set(userId, nextPreference);
    cameraStreamPreferenceState.value = new Map(cameraStreamPreferenceState.value);

    const localUserId = chatStore.currentUser?.id;
    if (localUserId !== userId || isDriveChannel.value) return;

    await applyCameraShareQuality(nextPreference);
    await updateCameraProducerEncoding(nextPreference);
  };

  const setCameraStreamFps = async (userId: string, fps: CameraStreamFps) => {
    await setCameraStreamPreference(userId, { fps });
  };

  const setCameraStreamResolution = async (userId: string, resolution: CameraStreamResolution) => {
    await setCameraStreamPreference(userId, { resolution });
  };

  let screenShareStarting = false;
  // Both share buttons end up here, and the browser's picker can stay open for long.
  const startScreenShare = async () => {
    if (screenShareStarting) return;
    screenShareStarting = true;
    try {
      await beginScreenShare();
    } finally {
      screenShareStarting = false;
    }
  };

  const beginScreenShare = async () => {
    if (!activeVoiceChannelId.value) {
      screenShareError.value = 'Join a voice channel before sharing your screen.';
      return;
    }
    if (isDriveChannel.value) {
      screenShareError.value = 'Screen sharing is not available in Drive Together channels.';
      return;
    }
    if (screenProducer.value) return;
    if (!canShareScreen.value) {
      screenShareError.value = 'You cannot share your screen in this channel.';
      return;
    }

    const channelId = activeVoiceChannelId.value;
    screenShareError.value = null;

    const readySendTransport = await waitForSendTransport();
    const isRequestCurrent = () => activeVoiceChannelId.value === channelId
      && !isDriveChannel.value
      && sendTransport.value === readySendTransport;
    if (!isRequestCurrent()) return;
    if (!readySendTransport) {
      screenShareError.value = 'Screen share is not ready yet. Please try again in a moment.';
      return;
    }

    const canProduceVideo = Boolean(device.value?.canProduce('video'));
    if (!canProduceVideo) {
      screenShareError.value = 'Failed to start screen share. Please try again.';
      return;
    }

    let requestedDisplayStream: MediaStream | null = null;
    try {
      const screenAudioConstraints = {
        channelCount: { ideal: 2 },
        sampleRate: { ideal: 48000 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        suppressLocalAudioPlayback: false
      };
      const displayOptions: DisplayMediaStreamOptions & {
        systemAudio?: 'include' | 'exclude';
        windowAudio?: 'system' | 'window' | 'exclude';
      } = {
        video: true,
        audio: screenAudioConstraints
      };
      if (isChromiumEngine()) {
        // Request both system audio (for whole-screen shares) and explicit per-window audio (for
        // window/game shares). Chrome 160 uses windowAudio: 'window' for process/window loopback
        // capture; without it Chrome may try the wrong audio path and fail to start the source.
        displayOptions.systemAudio = 'include';
        displayOptions.windowAudio = 'window';
      }

      let displayStream: MediaStream;
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
      } catch (captureError) {
        if (captureError instanceof TypeError) {
          // Browser rejected an option before showing a picker; safe to retry with minimal options.
          displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        } else {
          throw captureError;
        }
      }
      if (!isRequestCurrent()) {
        displayStream.getTracks().forEach((track) => track.stop());
        return;
      }

      requestedDisplayStream = displayStream;
      // A channel switch can happen while the browser picker or a producer is pending.
      const abortStaleShare = (pendingProducer?: any) => {
        if (isRequestCurrent()) return false;
        displayStream.getTracks().forEach((track) => track.stop());
        if (pendingProducer) {
          pendingProducer.close();
        }
        if (screenShareStream.value === displayStream) {
          cleanupScreenShareProducer();
        }
        return true;
      };
      if (abortStaleShare()) return;

      const videoTrack = displayStream.getVideoTracks()[0];
      if (!videoTrack) {
        displayStream.getTracks().forEach((track) => track.stop());
        screenShareError.value = 'No screen video track was provided by the browser.';
        return;
      }

      const localUserId = chatStore.currentUser?.id;
      let screenPreference = getScreenStreamPreference(localUserId || '');
      const nativeSettings = videoTrack.getSettings();
      const pixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const nativeWidth = nativeSettings.width
        || (typeof window !== 'undefined' ? Math.floor(window.screen.width * pixelRatio) : 1920);
      const nativeHeight = nativeSettings.height
        || (typeof window !== 'undefined' ? Math.floor(window.screen.height * pixelRatio) : 1080);
      if (localUserId) {
        screenNativeResolution.set(localUserId, { width: nativeWidth, height: nativeHeight });
        const normalizedPreference = normalizeScreenStreamPreferenceForSource(screenPreference, nativeHeight);
        if (normalizedPreference.resolution !== screenPreference.resolution) {
          screenPreference = normalizedPreference;
          screenStreamPreferenceState.value.set(localUserId, normalizedPreference);
          screenStreamPreferenceState.value = new Map(screenStreamPreferenceState.value);
        }
        await applyScreenTrackPreference(videoTrack, screenPreference);
      }
      applyScreenContentHint(videoTrack, screenPreference);
      if (abortStaleShare()) return;

      screenShareStream.value = displayStream;
      videoTrack.onended = () => {
        stopScreenShare();
      };

      const audioTrack = displayStream.getAudioTracks()[0] || null;
      if (audioTrack) {
        if (typeof audioTrack.applyConstraints === 'function') {
          void audioTrack.applyConstraints(screenAudioConstraints).catch(() => {});
        }
        audioTrack.onended = () => {
          if (!screenAudioProducer.value) return;
          const currentScreenAudioProducer = screenAudioProducer.value;
          screenAudioProducer.value = null;
          try {
            currentScreenAudioProducer.close();
          } catch (_e) {
            // no-op
          }

        };
      }

      const newScreenProducer = publish('screen', readySendTransport, videoTrack,
        current => getScreenSimulcastPlan(current, getScreenStreamPreference(localUserId || '')));
      if (abortStaleShare(newScreenProducer)) return;
      screenProducer.value = newScreenProducer;

      if (audioTrack && device.value?.canProduce('audio')) {
        try {
          const newScreenAudioProducer = publish('screen-audio', readySendTransport, audioTrack);
          if (abortStaleShare(newScreenAudioProducer)) return;
          screenAudioProducer.value = newScreenAudioProducer;

          screenAudioProducer.value.on('transportclose', () => {
            screenAudioProducer.value = null;
          });
        } catch (_audioError) {
          // Keep sharing video even if Chrome's window/tab audio track cannot be published.
          screenShareError.value = 'Screen sharing started, but screen audio could not be shared.';
        }
      }

      if (localUserId) {
        setUserScreenStream(localUserId, displayStream);
      }

      screenProducer.value.on('transportclose', () => {
        cleanupScreenShareProducer();
      });
    } catch (error) {
      if (!isRequestCurrent()) {
        requestedDisplayStream?.getTracks().forEach((track) => track.stop());
        if (requestedDisplayStream && screenShareStream.value === requestedDisplayStream) {
          cleanupScreenShareProducer();
        }
        return;
      }
      screenShareError.value = isDisplayAudioStartupFailure(error)
        ? 'Chrome could not start window audio capture. Make sure the selected window is playing audio and try again.'
        : 'Failed to start screen share. Please try again.';
      console.error('[WebRTC][screen] Failed to start screen share:', error);
      cleanupScreenShareProducer();
    }
  };

  const speakingUserIds = ref<Set<string>>(new Set());
  const speakingDetectors = new Map<string, SpeakingDetectorEntry>();
  const speakingContext = shallowRef<AudioContext | null>(null);
  let speakingInterval: number | null = null;

  const SPEAKING_THRESHOLD = 0.026;
  const SPEAKING_HOLD_MS = 180;

  const ping = ref<number>(0);
  const bandwidth = ref<number>(0);
  const pingHistory = ref<number[]>([]);
  const connectionQuality = ref<'good' | 'warning' | 'bad'>('good');
  const roomAnalytics = ref<any | null>(null);
  const roomAnalyticsLoading = ref(false);
  
  const isMuted = ref(false);
  const isDeafened = ref(false);
  const availableInputDevices = ref<MediaDeviceInfo[]>([]);
  const availableOutputDevices = ref<MediaDeviceInfo[]>([]);
  const saved = loadSettings();
  const selectedInputDeviceId = ref(saved.input);
  const selectedOutputDeviceId = ref(saved.output);
  const inputVolume = ref(saved.gain);
  const outputVolume = ref(saved.volume);

  const wantsOffer = ({ source, userId }: RemoteOffer) => {
    if (source === 'mic') return !isDeafened.value && outputVolume.value > 0 && !isVoiceParticipantMuted(userId) && getVoiceParticipantVolume(userId) > 0;
    if (source === 'camera' && isDriveChannel.value && !cameraReceivingEnabled.value) return false;
    // Sound keeps playing while the video is out of sight, for example in a background tab.
    if (source === 'screen-audio') return !isDeafened.value && outputVolume.value > 0 && !isScreenStreamMuted(userId) && getScreenStreamVolume(userId) > 0;
    return visibleVideoTiles.value.has(`${userId}:${source}`);
  };

  function releaseOffer(offer: RemoteOffer) {
    const id = offer.producerId;
    if (!id) return;
    offer.producerId = undefined;
    for (const [consumerId, producerId] of consumerToProducer) {
      if (producerId === id) closeConsumer(consumerId, 'subscription ended');
    }
    pendingConsumerProducerIds.delete(id);
    removeUserScreenByProducer(id);
    removeUserCameraByProducer(id);
    producerToSource.delete(id);
    producerToUser.delete(id);
  }

  function subscribe(offer: RemoteOffer, enabled: boolean) {
    if (!enabled) offer.failed = false;
    if (offer.failed) return;
    if (offer.requested === enabled) return;
    offer.requested = enabled;
    if (!enabled) releaseOffer(offer);
    chatStore.send('media_subscription', {
      channel_id: activeVoiceChannelId.value, transport_id: recvTransport.value?.id,
      offer_id: offer.id, source: offer.source, user_id: offer.userId, enabled
    });
  }

  function failSubscription(producerId: string) {
    for (const offer of offers.values()) {
      if (offer.producerId !== producerId) continue;
      subscribe(offer, false);
      // Retry on a fresh visibility edge, not in a tight loop on codec failure.
      offer.failed = true;
    }
  }

  watchEffect(() => {
    if (!activeVoiceChannelId.value || !recvTransport.value) return;
    for (const offer of offers.values()) subscribe(offer, wantsOffer(offer));
  });
  const voiceSettings = ref(saved.voice);
  const micMeter = shallowRef<Meter | null>(null);
  const micWarning = ref('');
  const talking = ref(false);
  const usesTalkKey = computed(() => voiceSettings.value.mode === 'Push to talk' || voiceGate.needsKey);
  const canTransmit = () => !isMuted.value && !isDeafened.value && !voiceGate.silenced && !voiceGate.whispering
    && (!usesTalkKey.value || talking.value || voiceGate.talkHeld || voiceGate.priorityHeld);
  function syncTransmission() {
    const enabled = canTransmit();
    if (producer.value && !producer.value.closed) {
      if (enabled) producer.value.resume();
      else producer.value.pause();
    }
    for (const track of localStream.value?.getAudioTracks() ?? []) track.enabled = enabled;
  }
  function releaseKey() { talking.value = false; syncTransmission(); }
  function handleTalk(event: KeyboardEvent) {
    if (!usesTalkKey.value || event.code !== voiceSettings.value.key) return;
    if (event.type === 'keyup') return releaseKey();
    if (!activeVoiceChannelId.value || event.repeat || isMicSuppressed() || event.defaultPrevented ||
      (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input,textarea,select') ||
        (event.code === 'Space' && event.target.closest('button'))))) return;
    event.preventDefault();
    talking.value = true;
    syncTransmission();
  }
  const canSelectOutputDevice = ref<boolean>(
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype
  );

  let statsInterval: number | null = null;
  let statsCollectionEpoch = 0;
  let lastBytesSent = 0;
  let lastBytesReceived = 0;
  let lastStatsTime = 0;
  const analyticsPreviousSamples: StatsPreviousSamples = new Map();
  let audioPipeline: Microphone | null = null;
  let capture: AbortController | undefined;
  let lostInput = false;
  let deviceChangeBound = false;

  watch([voiceSettings, selectedInputDeviceId, selectedOutputDeviceId, inputVolume, outputVolume], () => {
    try {
      localStorage.setItem(settingsKey, JSON.stringify({ voice: voiceSettings.value, input: selectedInputDeviceId.value,
        output: selectedOutputDeviceId.value, gain: inputVolume.value, volume: outputVolume.value }));
    } catch { /* Preferences remain usable in private browsing. */ }
    audioPipeline?.update(voiceSettings.value, inputVolume.value);
  }, { deep: true });
  watch([() => voiceSettings.value.mode, () => voiceSettings.value.key], releaseKey, { flush: 'sync' });
  watch(voiceGate, syncTransmission, { flush: 'sync' });
  watch(prioritySpeakers, () => applyAllRemoteAudioState());
  watch(micBitrate, (bitrate) => setMicrophoneBitrate(producer.value?.live, bitrate));
  watch([() => voiceSettings.value.profile, () => voiceSettings.value.engine, () => voiceSettings.value.echo], () => refreshActiveLocalAudio());

  const stopLocalInput = () => {
    capture?.abort();
    capture = undefined;
    audioPipeline = null;
    micMeter.value = null;
    micWarning.value = '';
    lostInput = false;
    talking.value = false;

    if (localStream.value) {
      localStream.value.getTracks().forEach(track => track.stop());
      localStream.value = null;
    }
  };

  const applyOutputSettingsToAudioElement = async (audio: AudioElementWithSinkId) => {
    if (canSelectOutputDevice.value && audio.setSinkId) {
      try {
        await audio.setSinkId(selectedOutputDeviceId.value === 'default' ? '' : selectedOutputDeviceId.value);
      } catch (error) {
        console.error('Failed to set audio output device:', error);
      }
    }
  };

  const refreshAudioDevices = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();

      availableInputDevices.value = devices.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
      availableOutputDevices.value = devices.filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default');
      if (lostInput && (voiceSettings.value.fallback || selectedInputDeviceId.value === 'default' ||
        availableInputDevices.value.some(d => d.deviceId === selectedInputDeviceId.value))) {
        refreshActiveLocalAudio();
      }
      if (selectedOutputDeviceId.value !== 'default' && availableOutputDevices.value.length &&
        !availableOutputDevices.value.some(d => d.deviceId === selectedOutputDeviceId.value)) {
        await setOutputDevice('default');
      }
    } catch (error) {
      console.error('Failed to enumerate audio devices:', error);
    }
  };

  const initAudioSystem = async () => {
    await refreshAudioDevices();

    if (!deviceChangeBound) {
      navigator.mediaDevices.addEventListener('devicechange', refreshAudioDevices);
      window.addEventListener('keydown', handleTalk);
      window.addEventListener('keyup', handleTalk, true);
      window.addEventListener('blur', () => { if (talking.value) releaseKey(); });
      deviceChangeBound = true;
    }
  };

  const createLocalAudioTrack = async (): Promise<MediaStreamTrack | null> => {
    stopLocalInput();
    capture = new AbortController();
    const { signal } = capture;
    try {
      const { openMicrophone } = await import('../audio/AudioProcessingPipeline');
      const open = (id: string) => openMicrophone(id, { ...voiceSettings.value }, inputVolume.value,
        value => { if (!signal.aborted) micMeter.value = value; },
        message => { if (!signal.aborted) micWarning.value = message; }, signal);
      let session: Microphone;
      try { session = await open(selectedInputDeviceId.value); }
      catch (error) {
        if (signal.aborted || !voiceSettings.value.fallback || selectedInputDeviceId.value === 'default' ||
          !(error instanceof DOMException && ['OverconstrainedError', 'NotFoundError'].includes(error.name))) throw error;
        micWarning.value = 'Selected microphone unavailable. Using the system default.';
        session = await open('default');
      }
      if (signal.aborted) return null;
      audioPipeline = session;
      session.update(voiceSettings.value, inputVolume.value);
      localStream.value = session.output;
      const track = session.output.getAudioTracks()[0]!;
      track.enabled = canTransmit();
      session.input.getAudioTracks()[0]!.onended = () => {
        if (signal.aborted) return;
        stopLocalInput();
        lostInput = true;
        micWarning.value = 'Microphone disconnected. Reconnect it or choose another input.';
        void refreshAudioDevices();
      };
      void refreshAudioDevices();
      return track;
    } catch (error) {
      if (signal.aborted) return null;
      lostInput = error instanceof DOMException && ['NotFoundError', 'OverconstrainedError'].includes(error.name);
      micWarning.value = 'Microphone unavailable. Check your device and permissions, then retry.';
      throw error;
    }
  };

  const isMicSuppressed = () => isMuted.value || isDeafened.value;

  const refreshActiveLocalAudio = () => {
    if (!activeVoiceChannelId.value || !sendTransport.value || isMicSuppressed()) return;
    void acquireLocalMic();
  };

  // While muted/deafened the browser microphone is fully released: an open capture stream makes the
  // OS/browser treat this as an active call and duck or silence other media playback.
  const releaseLocalMic = async () => {
    removeSpeakingDetector('local');
    if (producer.value) {
      try {
        producer.value.close();
        producer.value = null;
      } catch (error) {
        console.error('Failed to pause producer:', error);
      }
    }
    stopLocalInput();
  };

  const acquireLocalMic = async () => {
    const transport = sendTransport.value;
    if (!activeVoiceChannelId.value || !transport || isMicSuppressed()) return;
    try {
      const track = await createLocalAudioTrack();
      if (!track) return;
      if (chatStore.currentUser?.id && localStream.value) {
        addSpeakingDetector('local', chatStore.currentUser.id, localStream.value, true);
      }
      if (producer.value) {
        try {
          await producer.value.replaceTrack({ track });
        } catch (error) {
          console.error('Failed to replace producer track:', error);
          try {
            producer.value.close();
          } catch (_e) {
            // no-op
          }
          producer.value = publish('mic', transport, track);
        }
        syncTransmission();
        return;
      }
      producer.value = publish('mic', transport, track);
      syncTransmission();
    } catch (error) {
      console.error('Failed to open microphone:', error);
    }
  };

  const setInputDevice = async (deviceId: string) => {
    selectedInputDeviceId.value = deviceId;

    // Do not reopen the microphone while it is intentionally released.
    if (activeVoiceChannelId.value && sendTransport.value && !isMicSuppressed()) {
      await acquireLocalMic();
    }
  };

  const setOutputDevice = async (deviceId: string) => {
    selectedOutputDeviceId.value = deviceId;
    await Promise.all([...audioElements.values()].map(audio => applyOutputSettingsToAudioElement(audio as AudioElementWithSinkId)));
  };

  const setInputVolume = (value: number) => {
    inputVolume.value = Math.max(0, Math.min(200, value));
  };

  const setOutputVolume = (value: number) => {
    outputVolume.value = Math.max(0, Math.min(100, value));
    applyAllRemoteAudioState();
  };

  const ensureSpeakingContext = () => {
    if (!speakingContext.value || speakingContext.value.state === 'closed') {
      speakingContext.value = new AudioContext();
      webrtcLog('speaking', 'AudioContext created', {
        state: speakingContext.value.state,
        sampleRate: speakingContext.value.sampleRate,
      });
    }
    return speakingContext.value;
  };

  const hasAnalyserSpeakingDetector = () => {
    for (const detector of speakingDetectors.values()) {
      if (detector.mode === 'analyser') return true;
    }
    return false;
  };

  const stopSpeakingInterval = () => {
    if (speakingInterval !== null) {
      clearInterval(speakingInterval);
      speakingInterval = null;
    }
  };

  const recomputeSpeakingUsers = () => {
    const nextSpeakingUsers = new Set<string>();

    speakingDetectors.forEach((detector) => {
      let isSpeaking = detector.isSpeaking;
      if (detector.isLocal && (isMuted.value || isDeafened.value)) {
        isSpeaking = false;
      }
      if (isSpeaking) {
        nextSpeakingUsers.add(detector.userId);
      }
    });

    const previousSpeakingUsers = speakingUserIds.value;
    const speakingChanged = nextSpeakingUsers.size !== previousSpeakingUsers.size
      || [...nextSpeakingUsers].some((userId) => !previousSpeakingUsers.has(userId));
    // Only touch reactive state when the speaker set actually changes. Assigning every 120ms
    // forced HomeView (including all video tiles) to re-render continuously during calls.
    if (speakingChanged) {
      speakingUserIds.value = nextSpeakingUsers;
      webrtcLog('speaking', 'speaking users changed', {
        speakingUserIds: [...nextSpeakingUsers],
        detectorCount: speakingDetectors.size,
        audioContextState: speakingContext.value?.state ?? null,
      });
    }
  };

  const startSpeakingDetection = () => {
    if (!hasAnalyserSpeakingDetector()) {
      stopSpeakingInterval();
      return;
    }
    if (speakingInterval !== null) return;

    speakingInterval = window.setInterval(() => {
      const now = Date.now();
      let hasAnalyserDetector = false;

      speakingDetectors.forEach((detector) => {
        if (detector.mode !== 'analyser' || !detector.analyser || !detector.dataArray) return;
        hasAnalyserDetector = true;

        detector.analyser.getByteTimeDomainData(detector.dataArray);

        let sumSquares = 0;
        for (const sample of detector.dataArray) {
          const normalized = (sample - 128) / 128;
          sumSquares += normalized * normalized;
        }

        const rms = Math.sqrt(sumSquares / detector.dataArray.length);
        if (rms > SPEAKING_THRESHOLD) {
          detector.lastAboveThresholdAt = now;
        }

        detector.isSpeaking = now - detector.lastAboveThresholdAt <= SPEAKING_HOLD_MS;
      });

      if (!hasAnalyserDetector) {
        stopSpeakingInterval();
      }
      recomputeSpeakingUsers();
    }, 120);
  };

  const removeSpeakingDetector = (detectorKey: string) => {
    const detector = speakingDetectors.get(detectorKey);
    if (!detector) return;

    if (detector.workletNode) {
      try {
        detector.workletNode.port.onmessage = null;
      } catch (_e) {
        // no-op
      }
      try {
        detector.workletNode.disconnect();
      } catch (_e) {
        // no-op
      }
    }
    if (detector.gainNode) {
      try {
        detector.gainNode.disconnect();
      } catch (_e) {
        // no-op
      }
    }
    if (detector.analyser) {
      try {
        detector.analyser.disconnect();
      } catch (_e) {
        // no-op
      }
    }
    try {
      detector.source.disconnect();
    } catch (_e) {
      // no-op
    }

    speakingDetectors.delete(detectorKey);
    webrtcLog('speaking', 'speaking detector removed', {
      detectorKey,
      userId: detector.userId,
      isLocal: detector.isLocal,
      remainingDetectors: speakingDetectors.size,
    });

    if (!hasAnalyserSpeakingDetector()) {
      stopSpeakingInterval();
    }
    recomputeSpeakingUsers();
  };

  const addSpeakingDetector = (detectorKey: string, userId: string, stream: MediaStream, isLocal: boolean = false) => {
    if (speakingDetectors.has(detectorKey)) {
      removeSpeakingDetector(detectorKey);
    }

    const context = ensureSpeakingContext();
    let source: MediaStreamAudioSourceNode;
    try {
      source = context.createMediaStreamSource(stream);
    } catch (error) {
      webrtcWarn('speaking', 'Failed to create speaking detector source', {
        detectorKey,
        userId,
        isLocal,
        error,
      });
      return;
    }
    const entry: SpeakingDetectorEntry = {
      userId,
      isLocal,
      mode: 'pending',
      source,
      analyser: null,
      dataArray: null,
      workletNode: null,
      gainNode: null,
      lastAboveThresholdAt: Number.NEGATIVE_INFINITY,
      isSpeaking: false,
    };
    speakingDetectors.set(detectorKey, entry);

    webrtcLog('speaking', 'speaking detector added', {
      detectorKey,
      userId,
      isLocal,
      audioTrackCount: stream.getAudioTracks().length,
      audioTrackStates: stream.getAudioTracks().map((track) => ({
        id: track.id,
        enabled: track.enabled,
        muted: track.muted,
        readyState: track.readyState,
      })),
      audioContextState: context.state,
      detectorCount: speakingDetectors.size,
    });

    void loadSpeakingDetectorWorklet(context).then((workletSupported) => {
      if (speakingDetectors.get(detectorKey) !== entry) return;
      if (speakingContext.value !== context) return;
      if (isAudioContextClosed(context)) return;

      if (workletSupported) {
        try {
          const workletNode = new AudioWorkletNode(context, 'roguecord-speaking-detector', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: 'explicit',
          });
          const gainNode = context.createGain();
          gainNode.gain.value = 0;

          entry.workletNode = workletNode;
          entry.gainNode = gainNode;
          entry.mode = 'worklet';

          workletNode.port.onmessage = (event: MessageEvent) => {
            if (speakingDetectors.get(detectorKey) !== entry) return;
            const data = event.data;
            if (!data || data.type !== 'speaking') return;
            entry.isSpeaking = data.speaking === true;
            recomputeSpeakingUsers();
          };

          source.connect(workletNode);
          workletNode.connect(gainNode);
          gainNode.connect(context.destination);
          return;
        } catch (_workletError) {
          if (entry.workletNode) {
            try {
              entry.workletNode.port.onmessage = null;
            } catch (_e) {
              // no-op
            }
            try {
              entry.workletNode.disconnect();
            } catch (_e) {
              // no-op
            }
            entry.workletNode = null;
          }
          if (entry.gainNode) {
            try {
              entry.gainNode.disconnect();
            } catch (_e) {
              // no-op
            }
            entry.gainNode = null;
          }
          try {
            source.disconnect();
          } catch (_e) {
            // no-op
          }
          entry.mode = 'pending';
        }
      }

      if (speakingDetectors.get(detectorKey) !== entry) return;
      if (speakingContext.value !== context) return;
      if (isAudioContextClosed(context)) return;

      try {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.45;

        source.connect(analyser);
        entry.analyser = analyser;
        entry.dataArray = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        entry.lastAboveThresholdAt = Number.NEGATIVE_INFINITY;
        entry.isSpeaking = false;
        entry.mode = 'analyser';
        startSpeakingDetection();
      } catch (_analyserError) {
        removeSpeakingDetector(detectorKey);
      }
    });
  };

  const stopSpeakingDetection = async () => {
    stopSpeakingInterval();

    speakingDetectors.forEach((detector) => {
      if (detector.workletNode) {
        try {
          detector.workletNode.port.onmessage = null;
        } catch (_e) {
          // no-op
        }
        try {
          detector.workletNode.disconnect();
        } catch (_e) {
          // no-op
        }
      }
      if (detector.gainNode) {
        try {
          detector.gainNode.disconnect();
        } catch (_e) {
          // no-op
        }
      }
      if (detector.analyser) {
        try {
          detector.analyser.disconnect();
        } catch (_e) {
          // no-op
        }
      }
      try {
        detector.source.disconnect();
      } catch (_e) {
        // no-op
      }
    });

    speakingDetectors.clear();
    speakingUserIds.value = new Set();

    const context = speakingContext.value;
    speakingContext.value = null;
    if (context) {
      try {
        await context.close();
      } catch (_e) {
        // no-op
      }
    }
  };

  const isUserSpeaking = (userId: string) => speakingUserIds.value.has(userId);

  const evaluateAdaptiveVideoQuality = (recvPayload: any, now: number) => {
    const activeElements = new Set<HTMLVideoElement>();
    for (const video of getRegisteredVideoElements()) {
      activeElements.add(video);
    }
    for (const video of Array.from(adaptivePlaybackSamples.keys())) {
      if (!activeElements.has(video)) {
        adaptivePlaybackSamples.delete(video);
      }
    }
    if (!recvPayload || adaptiveVideoControllers.size === 0) return;

    const streams: any[] = Array.isArray(recvPayload.streams) ? recvPayload.streams : [];
    const inboundVideoStreams = streams.filter(
      (stream) => stream?.direction === 'inbound' && stream?.kind === 'video'
    );
    const trackToConsumer = new Map<string, string>();
    const midToConsumer = new Map<string, string>();
    for (const consumerId of adaptiveVideoControllers.keys()) {
      const consumer = consumers.value.get(consumerId);
      if (!consumer) continue;
      if (consumer.track?.id) trackToConsumer.set(consumer.track.id, consumerId);
      if (consumer.localId) midToConsumer.set(consumer.localId, consumerId);
    }

    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const playbackWindowValid = lastAdaptiveEvaluationAt > 0 && now - lastAdaptiveEvaluationAt <= 4500;
    const playbackByConsumer = new Map<string, { total: number; dropped: number }>();
    const viewports = new Map<string, ReturnType<typeof videoViewport>>();
    for (const video of activeElements) {
      const srcObject = video.srcObject as MediaStream | null;
      const track = srcObject && typeof (srcObject as MediaStream).getVideoTracks === 'function'
        ? (srcObject as MediaStream).getVideoTracks()[0]
        : null;
      if (!track) {
        adaptivePlaybackSamples.delete(video);
        continue;
      }
      const consumerId = trackToConsumer.get(track.id);
      if (!consumerId) {
        adaptivePlaybackSamples.delete(video);
        continue;
      }
      const rect = video.getBoundingClientRect();
      const isVisible = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < window.innerHeight && rect.left < window.innerWidth;
      if (isVisible || document.pictureInPictureElement === video) {
        const viewport = videoViewport(rect, video);
        const previous = viewports.get(consumerId);
        if (!previous || viewport.width * viewport.height > previous.width * previous.height) {
          viewports.set(consumerId, viewport);
        }
      }
      if (video.readyState < 2 || typeof video.getVideoPlaybackQuality !== 'function') {
        adaptivePlaybackSamples.delete(video);
        continue;
      }
      const quality = video.getVideoPlaybackQuality();
      const total = Number(quality.totalVideoFrames) || 0;
      const dropped = Number(quality.droppedVideoFrames) || 0;
      const previous = adaptivePlaybackSamples.get(video);
      adaptivePlaybackSamples.set(video, { trackId: track.id, total, dropped });
      if (hidden || !playbackWindowValid) continue;
      if (!previous || previous.trackId !== track.id || total < previous.total || dropped < previous.dropped) {
        continue;
      }
      // Offscreen tiles may be decoder-throttled by the browser; only treat drops on visible
      // video elements as local display/CPU pressure.
      if (!isVisible) continue;
      const aggregate = playbackByConsumer.get(consumerId) ?? { total: 0, dropped: 0 };
      aggregate.total += total - previous.total;
      aggregate.dropped += dropped - previous.dropped;
      playbackByConsumer.set(consumerId, aggregate);
    }
    lastAdaptiveEvaluationAt = now;

    const statByConsumer = new Map<string, any>();
    let totalAdaptiveVideoBitrateBps = 0;
    for (const consumerId of Array.from(adaptiveVideoControllers.keys())) {
      const consumer = consumers.value.get(consumerId);
      if (!consumer) {
        adaptiveVideoControllers.delete(consumerId);
        continue;
      }
      const stat = (consumer.track?.id
        ? inboundVideoStreams.find((stream) => stream.track_id === consumer.track.id)
        : null)
        ?? (consumer.localId
          ? inboundVideoStreams.find((stream) => stream.mid === consumer.localId)
          : null)
        ?? null;
      if (!stat) continue;
      statByConsumer.set(consumerId, stat);
      const bitrateKbps = Number(stat.bitrate_kbps);
      if (Number.isFinite(bitrateKbps) && bitrateKbps > 0) {
        totalAdaptiveVideoBitrateBps += Math.round(bitrateKbps * 1000);
      }
    }

    const availableIncomingRaw = Number(recvPayload.selected_candidate_pair?.available_incoming_bitrate_bps);
    const availableIncomingBps = Number.isFinite(availableIncomingRaw) && availableIncomingRaw > 0
      ? availableIncomingRaw
      : null;

    for (const [consumerId, controller] of adaptiveVideoControllers) {
      const stat = statByConsumer.get(consumerId);
      if (!stat) continue;
      const bitrateKbps = Number(stat.bitrate_kbps);
      const bitrateBps = Number.isFinite(bitrateKbps) && bitrateKbps >= 0
        ? Math.round(bitrateKbps * 1000)
        : null;
      const transportBudget = availableIncomingBps != null
        ? Math.max(0, Math.round(availableIncomingBps * 0.9) - Math.max(0, totalAdaptiveVideoBitrateBps - (bitrateBps ?? 0)))
        : null;
      const playback = playbackByConsumer.get(consumerId) ?? null;
      const decision = controller.evaluate({
        now,
        screen: producerToSource.get(consumerToProducer.get(consumerId) ?? '') === 'screen',
        viewport: viewports.get(consumerId) ?? videoViewport(),
        capacityBps: transportBudget,
        receiverEstimatedMaxBitrateBps: typeof stat.receiver_estimated_max_bitrate_bps === 'number'
          ? stat.receiver_estimated_max_bitrate_bps
          : null,
        bitrateBps,
        jitterMs: typeof stat.jitter_ms === 'number' ? stat.jitter_ms : null,
        packetsReceived: typeof stat.packets_received === 'number' ? stat.packets_received : null,
        packetsLost: typeof stat.packets_lost_total === 'number' ? stat.packets_lost_total : null,
        framesDecoded: typeof stat.frames_decoded === 'number' ? stat.frames_decoded : null,
        framesDropped: typeof stat.frames_dropped === 'number' ? stat.frames_dropped : null,
        totalFreezesDurationMs: typeof stat.total_freezes_duration_ms === 'number'
          ? stat.total_freezes_duration_ms
          : null,
        frameWidth: typeof stat.frame_width === 'number' ? stat.frame_width : null,
        frameHeight: typeof stat.frame_height === 'number' ? stat.frame_height : null,
        framesPerSecond: typeof stat.frames_per_second === 'number' ? stat.frames_per_second : null,
        playbackFramesDelta: playback ? playback.total : null,
        playbackDroppedDelta: playback ? playback.dropped : null,
        hidden
      });
      if (!decision) continue;
      const channelId = activeVoiceChannelId.value;
      if (!channelId) continue;
      chatStore.send('set_preferred_layers', {
        channel_id: channelId,
        consumer_id: consumerId,
        spatial_layer: decision.spatialLayer,
        temporal_layer: decision.temporalLayer
      });
      webrtcLog('simulcast', 'adaptive video layer changed', {
        channelId,
        consumerId,
        reason: decision.reason,
        spatialLayer: decision.spatialLayer,
        previousSpatial: decision.previousSpatial,
        temporalLayer: decision.temporalLayer,
        previousTemporal: decision.previousTemporal,
        availableIncomingBps,
        receiverEstimatedMaxBitrateBps: stat.receiver_estimated_max_bitrate_bps ?? null,
        bitrateBps,
        framesDropped: stat.frames_dropped ?? null,
        playbackFramesDelta: playback?.total ?? null,
        playbackDroppedDelta: playback?.dropped ?? null,
        totalFreezesDurationMs: stat.total_freezes_duration_ms ?? null,
        frameWidth: stat.frame_width ?? null,
        frameHeight: stat.frame_height ?? null
      });
    }
  };

  const collectTransportAnalyticsWithFallback = async (transport: any, direction: 'send' | 'recv') => {
    try {
      return await collectTransportAnalyticsAsync(transport, direction);
    } catch (_workerError) {
      return await collectTransportAnalytics(transport, direction, analyticsPreviousSamples);
    }
  };

  const startStatsCollection = () => {
    if (statsInterval) clearInterval(statsInterval);
    statsCollectionEpoch += 1;
    const collectionEpoch = statsCollectionEpoch;
    
    lastBytesSent = 0;
    lastBytesReceived = 0;
    lastStatsTime = Date.now();
    pingHistory.value = [];
    analyticsPreviousSamples.clear();
    resetTransportAnalyticsWorker();
    let collecting = false;

    const collectStatsTick = async () => {
      const tickEpoch = collectionEpoch;
      if (tickEpoch !== statsCollectionEpoch) return;
      if (collecting) return;
      if (!sendTransport.value && !recvTransport.value) return;
      collecting = true;

      let currentPing = 0;
      let currentBytesSent = 0;
      let currentBytesReceived = 0;
      let recvStatsPayload: any = null;
      const transportsPayload: any[] = [];

      try {
        if (sendTransport.value) {
          const sendResult = await collectTransportAnalyticsWithFallback(sendTransport.value, 'send');
          if (tickEpoch !== statsCollectionEpoch) return;
          if (sendResult) {
            transportsPayload.push(sendResult.payload);
            if (isWebrtcDebugEnabled()) {
              webrtcLog('stats', 'send transport stats', sendResult.logSummary);
            }
            if (sendResult.payload.selected_candidate_pair?.current_round_trip_time_ms != null) {
              currentPing = sendResult.payload.selected_candidate_pair.current_round_trip_time_ms;
            }
            currentBytesSent += sendResult.payload.bytes_sent || 0;
          }
        }

        if (tickEpoch !== statsCollectionEpoch) return;

        if (recvTransport.value) {
          const recvResult = await collectTransportAnalyticsWithFallback(recvTransport.value, 'recv');
          if (tickEpoch !== statsCollectionEpoch) return;
          if (recvResult) {
            recvStatsPayload = recvResult.payload;
            transportsPayload.push(recvResult.payload);
            if (isWebrtcDebugEnabled()) {
              webrtcLog('stats', 'recv transport stats', recvResult.logSummary);
            }
            if (recvResult.payload.selected_candidate_pair?.current_round_trip_time_ms != null && currentPing === 0) {
              currentPing = recvResult.payload.selected_candidate_pair.current_round_trip_time_ms;
            }
            currentBytesReceived += recvResult.payload.bytes_received || 0;
          }
        }

        if (tickEpoch !== statsCollectionEpoch) return;

        ping.value = Math.round(currentPing);
        pingHistory.value.push(ping.value);
        if (pingHistory.value.length > 20) {
          pingHistory.value.shift();
        }

        if (ping.value < 100) {
          connectionQuality.value = 'good';
        } else if (ping.value < 250) {
          connectionQuality.value = 'warning';
        } else {
          connectionQuality.value = 'bad';
        }

        const now = Date.now();
        const timeDiff = (now - lastStatsTime) / 1000;

        if (timeDiff > 0) {
          const bytesSentDiff = currentBytesSent - lastBytesSent;
          const bytesReceivedDiff = currentBytesReceived - lastBytesReceived;

          const totalBytesDiff = Math.max(0, bytesSentDiff) + Math.max(0, bytesReceivedDiff);
          bandwidth.value = Math.round((totalBytesDiff * 8) / 1000 / timeDiff);
        }

        lastBytesSent = currentBytesSent;
        lastBytesReceived = currentBytesReceived;
        lastStatsTime = now;

        if (activeVoiceChannelId.value && transportsPayload.length > 0) {
          chatStore.send('voice_client_stats', {
            channel_id: activeVoiceChannelId.value,
            timestamp: now,
            stats: {
              transports: transportsPayload
            }
          });
          if (isWebrtcDebugEnabled()) {
            webrtcLog('analytics', 'sent voice_client_stats', {
              channelId: activeVoiceChannelId.value,
              timestamp: now,
              pingMs: ping.value,
              bandwidthKbps: bandwidth.value,
              connectionQuality: connectionQuality.value,
              transports: transportsPayload.map((transport) => ({
                direction: transport.direction,
                transportId: transport.transport_id,
                connectionState: transport.connection_state,
                iceGatheringState: transport.ice_gathering_state,
                outBitrateKbps: transport.out_bitrate_kbps,
                inBitrateKbps: transport.in_bitrate_kbps,
                selectedPair: transport.selected_candidate_pair ? {
                  state: transport.selected_candidate_pair.state,
                  nominated: transport.selected_candidate_pair.nominated,
                  protocol: transport.selected_candidate_pair.protocol,
                  localType: transport.selected_candidate_pair.local_candidate?.candidate_type,
                  localAddress: transport.selected_candidate_pair.local_candidate?.address,
                  remoteType: transport.selected_candidate_pair.remote_candidate?.candidate_type,
                  remoteAddress: transport.selected_candidate_pair.remote_candidate?.address,
                  rttMs: transport.selected_candidate_pair.current_round_trip_time_ms,
                } : null,
                streams: transport.streams.map((stream: any) => ({
                  kind: stream.kind,
                  direction: stream.direction,
                  codec: stream.codec,
                  bitrateKbps: stream.bitrate_kbps,
                  packetsLost: stream.packets_lost,
                  frameWidth: stream.frame_width,
                  frameHeight: stream.frame_height,
                  framesPerSecond: stream.frames_per_second,
                }))
              }))
            });
          }
        }

        evaluateAdaptiveVideoQuality(recvStatsPayload, now);
        await syncScreenSize();
      } catch (error) {
        webrtcError('stats', 'Failed to collect WebRTC stats', { error });
      } finally {
        collecting = false;
      }
    };

    statsInterval = window.setInterval(() => {
      void collectStatsTick();
    }, 2000);
    void collectStatsTick();
  };

  const stopStatsCollection = () => {
    statsCollectionEpoch += 1;
    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }
    ping.value = 0;
    bandwidth.value = 0;
    pingHistory.value = [];
    connectionQuality.value = 'good';
    analyticsPreviousSamples.clear();
    resetTransportAnalyticsWorker();
    adaptivePlaybackSamples.clear();
    lastAdaptiveEvaluationAt = 0;
    roomAnalytics.value = null;
    roomAnalyticsLoading.value = false;
  };

  const requestRoomAnalytics = (channelId?: string) => {
    const targetChannelId = channelId || activeVoiceChannelId.value;
    if (!targetChannelId) return;
    if (!roomAnalytics.value || roomAnalytics.value.channel_id !== targetChannelId) {
      roomAnalyticsLoading.value = true;
    }
    webrtcLog('analytics', 'requesting voice room analytics', { channelId: targetChannelId });
    chatStore.send('get_voice_room_analytics', { channel_id: targetChannelId });
  };

  // The mic goes first: trouble with the playback of others must never leave it open.
  const applyMuteState = async () => {
    const mic = isMicSuppressed() ? releaseLocalMic() : acquireLocalMic();
    applyAllRemoteAudioState();
    await mic;
  };

  const toggleMute = async () => {
    if (isDeafened.value) {
      // If deafened, clicking mute will undeafen but keep muted
      isDeafened.value = false;
      isMuted.value = true;
    } else {
      isMuted.value = !isMuted.value;
    }
    await applyMuteState();

    if (activeVoiceChannelId.value) {
      chatStore.send('voice_state_update', {
        channel_id: activeVoiceChannelId.value,
        isMuted: isMuted.value,
        isDeafened: isDeafened.value
      });
    }
  };

  const toggleDeafen = async () => {
    isDeafened.value = !isDeafened.value;
    await applyMuteState();

    if (activeVoiceChannelId.value) {
      chatStore.send('voice_state_update', {
        channel_id: activeVoiceChannelId.value,
        isMuted: isMuted.value,
        isDeafened: isDeafened.value
      });
    }
  };

  const initDevice = async (routerRtpCapabilities: any) => {
    try {
      webrtcLog('device', 'initializing mediasoup-client Device', {
        codecs: (routerRtpCapabilities?.codecs || []).map((codec: any) => codec?.mimeType),
        headerExtensionsCount: routerRtpCapabilities?.headerExtensions?.length ?? 0,
      });
      device.value = new Device();
      // Keep the router's codec priority (AV1 > H265 > H264 > VP9 > VP8) instead of the browser's
      // local codec order so both ends negotiate the highest-priority shared codec.
      await device.value.load({ routerRtpCapabilities, preferLocalCodecsOrder: false });
      webrtcLog('device', 'mediasoup-client Device loaded', {
        handlerName: (device.value as any).handlerName ?? null,
        rtpCapabilitiesCodecs: (device.value.rtpCapabilities?.codecs || []).map((codec: any) => codec?.mimeType),
      });
    } catch (error) {
      webrtcError('device', 'Failed to initialize Mediasoup device', { error });
    }
  };

  const buildTransportOptions = (payload: any) => {
    const rawCandidates = Array.isArray(payload.transportOptions?.iceCandidates)
      ? payload.transportOptions.iceCandidates
      : [];
    const transportOptions = { ...(payload.transportOptions || {}) };
    if (Array.isArray(transportOptions.iceCandidates)) {
      transportOptions.iceCandidates = transportOptions.iceCandidates.filter(
        (candidate: any) => typeof candidate?.protocol !== 'string' || candidate.protocol.toLowerCase() === 'udp'
      );
    }
    if (Array.isArray(payload.iceServers) && payload.iceServers.length > 0) {
      transportOptions.iceServers = payload.iceServers;
    }
    if (payload.iceTransportPolicy === 'relay' || payload.iceTransportPolicy === 'all') {
      transportOptions.iceTransportPolicy = payload.iceTransportPolicy;
    }

    webrtcLog('transport', 'building mediasoup-client transport options', {
      channelId: payload.channel_id ?? null,
      direction: payload.direction ?? null,
      transportId: transportOptions.id ?? null,
      iceTransportPolicy: transportOptions.iceTransportPolicy ?? null,
      iceServers: maskIceServersForLog(transportOptions.iceServers),
      rawIceCandidates: rawCandidates,
      filteredIceCandidates: transportOptions.iceCandidates ?? [],
      iceParameters: transportOptions.iceParameters ? {
        usernameFragment: transportOptions.iceParameters.usernameFragment ?? null,
        iceLite: transportOptions.iceParameters.iceLite ?? null,
        passwordLength: transportOptions.iceParameters.password?.length ?? 0,
      } : null,
      dtlsParameters: transportOptions.dtlsParameters ? {
        role: transportOptions.dtlsParameters.role ?? null,
        fingerprintCount: transportOptions.dtlsParameters.fingerprints?.length ?? 0,
      } : null,
      deviceHandlerName: device.value ? ((device.value as any).handlerName ?? 'unknown') : null,
    });

    if (!transportOptions.iceServers?.length) {
      webrtcWarn('transport', 'no iceServers configured for transport (TURN relay disabled)', {
        channelId: payload.channel_id ?? null,
        direction: payload.direction ?? null,
      });
    } else if (transportOptions.iceTransportPolicy !== 'relay') {
      webrtcWarn('transport', 'iceTransportPolicy is not "relay"', {
        channelId: payload.channel_id ?? null,
        direction: payload.direction ?? null,
        iceTransportPolicy: transportOptions.iceTransportPolicy ?? 'all (default)',
      });
    }

    return transportOptions;
  };

  const clearVoiceRejoinTimer = () => {
    if (voiceRejoinTimer !== null) {
      cancelVoiceTimer(voiceRejoinTimer);
      voiceRejoinTimer = null;
    }
  };

  const clearVoiceRecoveryTimer = () => {
    if (voiceRecoveryTimer !== null) {
      cancelVoiceTimer(voiceRecoveryTimer);
      voiceRecoveryTimer = null;
    }
  };

  const clearVoiceTimers = () => {
    clearVoiceRejoinTimer();
    clearVoiceRecoveryTimer();
  };

  const joinVoiceChannel = (channelId: string, { takeover = true } = {}) => {
    if (activeVoiceChannelId.value === channelId) {
      lastActiveVoiceChannelId.value = null;
      clearVoiceTimers();
      return;
    }

    clearVoiceTimers();

    if (activeVoiceChannelId.value) {
      leaveVoiceChannel();
    }

    lastActiveVoiceChannelId.value = null;

    webrtcLog('voice', 'joinVoiceChannel', {
      channelId,
      isMuted: isMuted.value,
      isDeafened: isDeafened.value,
      connected: chatStore.isConnected,
      takeover,
    });
    activeVoiceChannelId.value = channelId;
    chatStore.send('join_voice_channel', {
      channel_id: channelId,
      isMuted: isMuted.value,
      isDeafened: isDeafened.value,
      takeover,
      session_id: voiceSessionId,
      ...joinDetails(channelId),
    });
  };

  const leaveVoiceChannel = (options: { preserveCameraCapture?: boolean; takenOver?: boolean } = {}) => {
    if (options.preserveCameraCapture !== true) {
      lastActiveVoiceChannelId.value = null;
      lastVoiceRecoveryAt = null;
      clearVoiceTimers();
    }
    if (!activeVoiceChannelId.value) {
      if (options.preserveCameraCapture !== true) {
        cleanupScreenShareProducer();
        cleanupCameraShareProducer();
        cameraShareError.value = null;
      }
      return;
    }
    const leavingChannelId = activeVoiceChannelId.value;

    webrtcLog('voice', 'leaveVoiceChannel', {
      channelId: leavingChannelId,
      preserveCameraCapture: Boolean(options.preserveCameraCapture),
      hasSendTransport: Boolean(sendTransport.value),
      hasRecvTransport: Boolean(recvTransport.value),
      hasProducer: Boolean(producer.value),
      consumers: consumers.value.size,
    });

    // On a dropped connection, keep the local camera capture (and any in-progress recording)
    // alive so it can be re-published when the connection returns. A first-run orientation
    // preview is also kept alive so a brief outage does not hide the rotate popup.
    const preserveCamera = options.preserveCameraCapture === true
      && (Boolean(cameraProducer.value) || cameraShareDetached.value || cameraSharePreviewing.value);

    const leavingTransport = sendTransport.value;
    sendTransport.value = null;
    if (!options.takenOver) chatStore.send('leave_voice_channel', { channel_id: leavingChannelId, will_return: options.preserveCameraCapture === true });
    
    stopLocalInput();
    cleanupScreenShareProducer();
    if (preserveCamera) detachCameraShare();
    else cleanupCameraShareProducer();
    cameraShareError.value = null;

    if (localStream.value) {
      localStream.value.getTracks().forEach(track => track.stop());
      localStream.value = null;
    }

    if (producer.value) {
      producer.value.close();
      producer.value = null;
    }
    
    leavingTransport?.close();
    
    if (recvTransport.value) {
      recvTransport.value.close();
      recvTransport.value = null;
    }
    
    consumers.value.forEach(consumer => consumer.close());
    consumers.value.clear();
    
    audioElements.forEach(audio => {
      audio.pause();
      audio.srcObject = null;
    });
    audioElements.clear();
    screenAudioConsumersByUser.clear();
    voiceAudioConsumersByUser.clear();
    
    producerToUser.clear();
    offers.clear();
    producerToSource.clear();
    consumerToProducer.clear();
    adaptiveVideoControllers.clear();
    adaptivePlaybackSamples.clear();
    lastAdaptiveEvaluationAt = 0;
    desiredProducerActiveLayers.clear();
    producerActiveLayerQueues.clear();
    screenNativeResolution.clear();
    cameraReceivingEnabled.value = false;
    cameraProducersPendingSubscription.clear();
    pendingConsumerProducerIds.clear();
    userScreenStreams.value.forEach((stream) => {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_e) {
          // no-op
        }
      });
    });
    userScreenStreams.value.clear();
    userScreenStreams.value = new Map(userScreenStreams.value);
    if (preserveCamera) {
      // Keep only the local driver's preserved camera stream; drop stale remote camera entries.
      const localUserId = chatStore.currentUser?.id;
      for (const [userId, stream] of [...userCameraStreams.value.entries()]) {
        if (userId === localUserId) continue;
        stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_e) {
            // no-op
          }
        });
        userCameraStreams.value.delete(userId);
      }
      userCameraStreams.value = new Map(userCameraStreams.value);
    } else {
      userCameraStreams.value.forEach((stream) => {
        stream.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch (_e) {
            // no-op
          }
        });
      });
      userCameraStreams.value.clear();
      userCameraStreams.value = new Map(userCameraStreams.value);
    }

    remoteStreams.value.clear();
    voiceParticipants.value = [];
    activeVoiceChannelId.value = null;
    device.value = null;
    speakingUserIds.value = new Set();

    stopStatsCollection();
    void stopSpeakingDetection();
    webrtcLog('voice', 'leaveVoiceChannel completed', {
      previousChannelId: leavingChannelId,
    });
  };

  const scheduleVoiceRejoin = (channelId: string, delayMs: number) => {
    clearVoiceTimers();
    voiceRejoinTimer = scheduleVoiceTimer(() => {
      voiceRejoinTimer = null;
      if (!chatStore.isConnected) return;
      if (activeVoiceChannelId.value === channelId) return;
      if (lastActiveVoiceChannelId.value !== channelId) return;
      // Recovery must not steal a call back from a newer tab.
      joinVoiceChannel(channelId, { takeover: false });
    }, delayMs);
  };

  const recoverVoiceCall = (channelId: string, reason: string) => {
    if (!channelId) return;
    if (activeVoiceChannelId.value !== channelId) return;
    if (!chatStore.isConnected) return;
    const now = Date.now();
    const elapsedMs = lastVoiceRecoveryAt !== null ? now - lastVoiceRecoveryAt : 0;
    if (lastVoiceRecoveryAt !== null && elapsedMs < VOICE_RECOVERY_COOLDOWN_MS) {
      const retryDelayMs = Math.max(250, VOICE_RECOVERY_COOLDOWN_MS - elapsedMs + 100);
      webrtcLog('voice', 'deferring voice recovery during cooldown', {
        channelId,
        reason,
        elapsedMs,
        retryDelayMs,
      });
      scheduleVoiceRecovery(channelId, retryDelayMs, reason);
      return;
    }
    lastVoiceRecoveryAt = now;
    webrtcLog('voice', 'recovering voice call', { channelId, reason });
    lastActiveVoiceChannelId.value = channelId;
    leaveVoiceChannel({ preserveCameraCapture: true });
    scheduleVoiceRejoin(channelId, 200);
  };

  const scheduleVoiceRecovery = (channelId: string, delayMs: number, reason: string) => {
    if (!channelId || activeVoiceChannelId.value !== channelId) return;
    clearVoiceRecoveryTimer();
    voiceRecoveryTimer = scheduleVoiceTimer(() => {
      voiceRecoveryTimer = null;
      recoverVoiceCall(channelId, reason);
    }, delayMs);
  };

  const refreshVoiceTransportRecovery = (channelId: string) => {
    if (!channelId || activeVoiceChannelId.value !== channelId) return;
    const activeStates = [sendTransport.value, recvTransport.value]
      .map((transport) => transport ? voiceTransportStates.get(transport) : undefined);
    if (activeStates.includes('failed')) {
      scheduleVoiceRecovery(channelId, 150, 'transport failed');
      return;
    }
    if (activeStates.includes('disconnected')) {
      scheduleVoiceRecovery(channelId, 8000, 'transport disconnected');
      return;
    }
    clearVoiceRecoveryTimer();
  };

  const attachVoiceTransportRecovery = (transport: any, channelId: string, direction: 'send' | 'recv') => {
    if (!transport || typeof transport.on !== 'function') return;
    transport.on('connectionstatechange', (state: string) => {
      voiceTransportStates.set(transport, state);
      if (state === 'failed' || state === 'disconnected') {
        webrtcLog('transport', 'transport unhealthy; evaluating voice recovery', {
          channelId,
          direction,
          state,
        });
      }
      refreshVoiceTransportRecovery(channelId);
    });
  };

  const applyVoiceFlags = (user: any, { isMuted, isDeafened, isServerMuted, isServerDeafened }: any) => {
    Object.assign(user, { isMuted, isDeafened, isServerMuted, isServerDeafened });
  };

  const handleMessage = async (message: any) => {
    const { type, payload } = message;
    
    switch (type) {
      case 'authenticated':
        if (activeVoiceChannelId.value) {
          const id = activeVoiceChannelId.value;
          lastActiveVoiceChannelId.value = id;
          // Preserve the camera capture across the re-auth/rejoin so a recording is not interrupted.
          leaveVoiceChannel({ preserveCameraCapture: true });
          // Rejoin after a short delay to ensure state is clean
          scheduleVoiceRejoin(id, 100);
        } else if (lastActiveVoiceChannelId.value) {
          const id = lastActiveVoiceChannelId.value;
          scheduleVoiceRejoin(id, 100);
        }
        break;

      case 'voice_participants_list':
        const newMap = new Map<string, any[]>();
        for (const [channelId, users] of Object.entries(payload.participants)) {
          newMap.set(channelId, normalizeParticipants(users as any[]));
        }
        channelParticipants.value = newMap;

        const times = new Map<string, number>();
        for (const [channelId, startedAt] of Object.entries(payload.callStartTimes || {})) {
          times.set(channelId, startedAt as number);
        }
        callStartedAt.value = times;
        break;

      case 'voice_channel_joined':
        if (payload.started_at != null) {
          callStartedAt.value.set(payload.channel_id, payload.started_at);
          callStartedAt.value = new Map(callStartedAt.value);
        }
        if (payload.channel_id !== activeVoiceChannelId.value) {
          // Left while the server was still letting us in.
          chatStore.send('leave_voice_channel', { channel_id: payload.channel_id });
          return;
        }
        chatStore.send('voice_state_update', {
          channel_id: payload.channel_id,
          isMuted: isMuted.value,
          isDeafened: isDeafened.value
        });
        webrtcLog('voice', 'voice_channel_joined received', {
          channelId: payload.channel_id,
          users: (payload.users || []).map((user: any) => ({ id: user?.id ?? null, username: user?.username ?? null })),
          startedAt: payload.started_at ?? null,
          rtpCapabilities: {
            codecs: (payload.rtpCapabilities?.codecs || []).map((codec: any) => codec?.mimeType),
            headerExtensionsCount: payload.rtpCapabilities?.headerExtensions?.length ?? 0,
          },
        });
        await initDevice(payload.rtpCapabilities);
        if (payload.channel_id !== activeVoiceChannelId.value) return;
        voiceParticipants.value = normalizeParticipants(payload.users);

        speakingUserIds.value = new Set();

        // Create send and recv transports
        webrtcLog('voice', 'requesting send and recv transports', { channelId: payload.channel_id });
        chatStore.send('create_webrtc_transport', { channel_id: payload.channel_id, direction: 'send' });
        chatStore.send('create_webrtc_transport', {
          channel_id: payload.channel_id, direction: 'recv',
          rtpCapabilities: device.value && receivableRtpCapabilities(device.value.recvRtpCapabilities)
        });
        
        startStatsCollection();
        break;

      case 'voice_session_taken_over': {
        if (payload?.channel_id && (payload.channel_id === activeVoiceChannelId.value
          || (!activeVoiceChannelId.value && payload.channel_id === lastActiveVoiceChannelId.value))) {
          webrtcLog('voice', 'voice session taken over; leaving channel', {
            channelId: payload.channel_id,
          });
          leaveVoiceChannel({ takenOver: true });
        }
        break;
      }

      case 'voice_call_started':
        callStartedAt.value.set(payload.channel_id, payload.started_at);
        callStartedAt.value = new Map(callStartedAt.value);
        break;

      case 'voice_call_ended':
        if (callStartedAt.value.delete(payload.channel_id)) {
          callStartedAt.value = new Map(callStartedAt.value);
        }
        break;
        
      case 'user_joined_voice':
        const joinedUser = mergeParticipantWithKnownUser(payload.user);

        if (payload.channel_id === activeVoiceChannelId.value && !voiceParticipants.value.find(u => u.id === joinedUser.id)) {
          voiceParticipants.value.push(joinedUser);
        }
        
        const currentParticipants = channelParticipants.value.get(payload.channel_id) || [];
        if (!currentParticipants.find(u => u.id === joinedUser.id)) {
          const newParticipants = [...currentParticipants, joinedUser];
          channelParticipants.value.set(payload.channel_id, newParticipants);
          channelParticipants.value = new Map(channelParticipants.value);
        }
        break;
        
      case 'user_left_voice':
        const participants = channelParticipants.value.get(payload.channel_id);
        if (participants) {
          const newParticipants = participants.filter(u => u.id !== payload.user_id);
          if (newParticipants.length === 0) {
            // A takeover briefly empties the roster; only voice_call_ended ends the timer.
            channelParticipants.value.delete(payload.channel_id);
          } else {
            channelParticipants.value.set(payload.channel_id, newParticipants);
          }
          channelParticipants.value = new Map(channelParticipants.value);
        }

        if (payload.channel_id === activeVoiceChannelId.value) {
          voiceParticipants.value = voiceParticipants.value.filter(u => u.id !== payload.user_id);
          for (const [key, offer] of offers) if (offer.userId === payload.user_id) offers.delete(key);
          
          const producersToRemove = new Set<string>();
          for (const [prodId, userId] of producerToUser.entries()) {
            if (userId === payload.user_id) {
              producersToRemove.add(prodId);
              screenShareNotificationProducerIds.delete(prodId);
              cameraProducersPendingSubscription.delete(prodId);
              pendingConsumerProducerIds.delete(prodId);
              removeUserScreenByProducer(prodId);
              removeUserCameraByProducer(prodId);
            }
          }

          for (const [consId, prodId] of [...consumerToProducer.entries()]) {
            if (producersToRemove.has(prodId)) {
              closeConsumer(consId, 'remote user left voice channel');
            }
          }

          for (const prodId of producersToRemove) {
            producerToUser.delete(prodId);
            producerToSource.delete(prodId);
          }

          remoteStreams.value = new Map(remoteStreams.value);
        }
        break;

      case 'channel_deleted':
        channelParticipants.value.delete(payload.channel_id);
        channelParticipants.value = new Map(channelParticipants.value);

        if (callStartedAt.value.delete(payload.channel_id)) {
          callStartedAt.value = new Map(callStartedAt.value);
        }

        if (payload.channel_id === activeVoiceChannelId.value) {
          leaveVoiceChannel();
        }
        break;

      case 'voice_state_updated':
        if (payload.channel_id === activeVoiceChannelId.value) {
          const user = voiceParticipants.value.find(u => u.id === payload.user_id);
          if (user) applyVoiceFlags(user, payload);
        }
        
        const stateParticipants = channelParticipants.value.get(payload.channel_id);
        if (stateParticipants) {
          const user = stateParticipants.find(u => u.id === payload.user_id);
          if (user) {
            applyVoiceFlags(user, payload);
            channelParticipants.value = new Map(channelParticipants.value);
          }
        }
        break;

      case 'webrtc_transport_created':
        if (payload.channel_id !== activeVoiceChannelId.value || !device.value) {
          webrtcWarn('transport', 'ignoring webrtc_transport_created', {
            channelId: payload?.channel_id ?? null,
            activeChannelId: activeVoiceChannelId.value,
            hasDevice: Boolean(device.value),
            direction: payload?.direction ?? null,
          });
          return;
        }

        webrtcLog('transport', 'received webrtc_transport_created', {
          channelId: payload.channel_id,
          direction: payload.direction,
          transportId: payload.transportOptions?.id ?? null,
          iceTransportPolicy: payload.iceTransportPolicy ?? null,
          iceServers: maskIceServersForLog(payload.iceServers),
          iceCandidates: payload.transportOptions?.iceCandidates ?? [],
        });
        
        if (payload.direction === 'send') {
          sendTransport.value = device.value.createSendTransport(buildTransportOptions(payload));
          attachTransportDebugLogging(sendTransport.value, {
            channelId: payload.channel_id,
            direction: 'send',
          });
          attachVoiceTransportRecovery(sendTransport.value, payload.channel_id, 'send');
          webrtcLog('sendTransport', 'send transport created', {
            channelId: payload.channel_id,
            transportId: sendTransport.value.id,
          });
          
          sendTransport.value.on('connect', ({ dtlsParameters }: any, callback: any, _errback: any) => {
            webrtcLog('sendTransport', 'connect event fired', {
              channelId: payload.channel_id,
              transportId: sendTransport.value!.id,
              dtlsRole: dtlsParameters?.role ?? null,
              dtlsFingerprints: dtlsParameters?.fingerprints?.length ?? 0,
              connectionState: transportDebugStates.get(sendTransport.value)?.connectionState ?? null,
            });
            chatStore.send('connect_webrtc_transport', {
              channel_id: payload.channel_id,
              transport_id: sendTransport.value!.id,
              dtlsParameters
            });
            
            // We need to wait for the server to confirm connection
            // For simplicity, we'll just call callback immediately
            // A better approach is to use a request-response pattern over WS
            callback();
          });
          
          sendTransport.value.on('produce', async ({ kind, rtpParameters, appData }: any, callback: any, errback: any) => {
            const source = resolveMediaSource(appData?.source, kind);
            const requestId = typeof crypto?.randomUUID === 'function'
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

            webrtcLog('produce', 'produce event fired', {
              channelId: payload.channel_id,
              transportId: sendTransport.value!.id,
              kind,
              source,
              requestId,
              appData,
              rtpParameters: {
                mid: rtpParameters?.mid ?? null,
                codecs: (rtpParameters?.codecs || []).map((codec: any) => codec?.mimeType),
                encodings: (rtpParameters?.encodings || []).map((encoding: any) => ({
                  ssrc: encoding?.ssrc ?? null,
                  rid: encoding?.rid ?? null,
                  scaleResolutionDownBy: encoding?.scaleResolutionDownBy ?? null,
                  maxBitrate: encoding?.maxBitrate ?? 0,
                  maxFramerate: encoding?.maxFramerate ?? 0,
                  scalabilityMode: encoding?.scalabilityMode ?? null,
                  active: encoding?.active ?? null,
                })),
                headerExtensionsCount: rtpParameters?.headerExtensions?.length ?? 0,
              },
            });

            let settled = false;
            let producedTimeout: number | null = null;
            let timedOut = false;
            const cleanupProducedWait = () => {
              if (producedTimeout !== null) {
                window.clearTimeout(producedTimeout);
                producedTimeout = null;
              }
              chatStore.removeMessageListener(onProduced);
            };

            const onProduced = (msg: any) => {
              if (msg.type === 'webrtc_error' && msg.payload?.request_id === requestId) {
                cleanupProducedWait();
                if (!timedOut) errback(new Error(msg.payload.message));
                return;
              }
              if (
                msg.type === 'produced'
                && msg.payload.channel_id === payload.channel_id
                && msg.payload.request_id === requestId
              ) {
                settled = true;
                cleanupProducedWait();
                if (timedOut) {
                  // Too late: a new attempt has replaced this one, and viewers must not get both.
                  chatStore.send('close_producer', { channel_id: payload.channel_id, producer_id: msg.payload.id });
                  return;
                }
                webrtcLog('produce', 'produce ACK received', {
                  channelId: payload.channel_id,
                  source,
                  requestId,
                  producerId: msg.payload.id
                });
                callback({ id: msg.payload.id });
              }
            };

            chatStore.addMessageListener(onProduced);

            producedTimeout = window.setTimeout(() => {
              if (settled) return;
              timedOut = true;
              producedTimeout = window.setTimeout(cleanupProducedWait, 60_000);
              webrtcWarn('produce', 'produce ACK timeout', {
                source,
                requestId,
                channelId: payload.channel_id,
                transportId: sendTransport.value?.id ?? null,
                connectionState: sendTransport.value ? transportDebugStates.get(sendTransport.value)?.connectionState ?? null : null,
              });
              errback(new Error(`Produce ACK timeout for source: ${source}`));
            }, 5000);

            webrtcLog('produce', 'sending produce request', {
              channelId: payload.channel_id,
              transportId: sendTransport.value!.id,
              kind,
              source,
              requestId,
            });

            // A whisper must never reach the handler for microphones, which the whole call hears.
            chatStore.send(appData?.source === 'whisper' ? 'voice_whisper_produce' : 'produce', {
              channel_id: payload.channel_id,
              transport_id: sendTransport.value!.id,
              kind,
              rtpParameters,
              source,
              simulcast: appData?.simulcast,
              offer_id: appData?.offerId,
              request_id: requestId
            });
          });
          
          // Start producing audio with the configured device/gain/noise-gate chain.
          // While muted/deafened the microphone stays closed and is opened on first unmute.
          try {
            const audioTrack = isMicSuppressed() ? null : await createLocalAudioTrack();
            webrtcLog('produce', 'local audio track state after createLocalAudioTrack', {
              channelId: payload.channel_id,
              hasTrack: Boolean(audioTrack),
              isMicSuppressed: isMicSuppressed(),
              trackSettings: audioTrack?.getSettings?.() ?? null,
              muted: isMuted.value,
              deafened: isDeafened.value,
            });

            if (audioTrack) {
              if (chatStore.currentUser?.id && localStream.value) {
                addSpeakingDetector('local', chatStore.currentUser.id, localStream.value, true);
              }

              producer.value = publish('mic', sendTransport.value, audioTrack);
              syncTransmission();
              webrtcLog('produce', 'local microphone announced', {
                channelId: payload.channel_id,
                offerId: producer.value.offerId,
                paused: producer.value?.paused ?? null,
                trackEnabled: audioTrack.enabled,
                trackMuted: audioTrack.muted,
              });
            }
          } catch (error) {
            webrtcError('produce', 'Failed to get user media or produce local audio', {
              channelId: payload.channel_id,
              error,
            });
          }

          // Re-publish a camera capture that was preserved across a reconnect so an in-progress
          // track recording keeps running without re-acquiring the camera.
          if (cameraShareDetached.value) void resumeCameraShare();

        } else if (payload.direction === 'recv') {
          recvTransport.value = device.value.createRecvTransport(buildTransportOptions(payload));
          attachTransportDebugLogging(recvTransport.value, {
            channelId: payload.channel_id,
            direction: 'recv',
          });
          attachVoiceTransportRecovery(recvTransport.value, payload.channel_id, 'recv');
          webrtcLog('recvTransport', 'recv transport created', {
            channelId: payload.channel_id,
            transportId: recvTransport.value.id,
          });
          
          recvTransport.value.on('connect', ({ dtlsParameters }: any, callback: any, _errback: any) => {
            webrtcLog('recvTransport', 'connect event fired', {
              channelId: payload.channel_id,
              transportId: recvTransport.value!.id,
              dtlsRole: dtlsParameters?.role ?? null,
              dtlsFingerprints: dtlsParameters?.fingerprints?.length ?? 0,
              connectionState: transportDebugStates.get(recvTransport.value)?.connectionState ?? null,
            });
            chatStore.send('connect_webrtc_transport', {
              channel_id: payload.channel_id,
              transport_id: recvTransport.value!.id,
              dtlsParameters
            });
            callback();
          });
          
          // Request existing producers
          webrtcLog('recvTransport', 'requesting existing producers', { channelId: payload.channel_id });
          chatStore.send('get_producers', { channel_id: payload.channel_id });
        }
        break;

      case 'webrtc_transport_connected':
        webrtcLog('transport', 'received webrtc_transport_connected ack', {
          channelId: payload?.channel_id ?? null,
          transportId: payload?.transport_id ?? null,
        });
        break;

      case 'webrtc_error': {
        webrtcError('transport', 'received webrtc_error from server', payload);
        const errorStage = payload?.stage;
        const errorChannelId = typeof payload?.channel_id === 'string' ? payload.channel_id : null;

        if (errorStage === 'consume' && payload?.producer_id) {
          failSubscription(payload.producer_id);
          pendingConsumerProducerIds.delete(payload.producer_id);
          cameraProducersPendingSubscription.delete(payload.producer_id);
          webrtcWarn('consume', 'consume request failed on server', {
            channelId: errorChannelId,
            producerId: payload.producer_id,
            requestId: payload?.request_id ?? null,
            message: payload?.message ?? null,
          });
        }

        if (errorStage === 'create_transport' || errorStage === 'connect_transport') {
          recoverVoiceCall(
            errorChannelId || activeVoiceChannelId.value || '',
            `webrtc_error:${errorStage}`
          );
        }

        if (errorStage === 'produce' && (payload?.source === 'screen' || payload?.source === 'screen-audio')) {
          screenShareError.value = `Screen share failed: ${payload?.message || 'unknown error'}`;
        } else if (errorStage === 'produce' && payload?.source === 'camera') {
          cameraShareError.value = `Camera share failed: ${payload?.message || 'unknown error'}`;
        }
        break;
      }

      case 'voice_room_analytics':
        if (!payload || (activeVoiceChannelId.value && payload.channel_id !== activeVoiceChannelId.value)) {
          webrtcWarn('analytics', 'ignoring voice_room_analytics for inactive channel', {
            payloadChannelId: payload?.channel_id ?? null,
            activeChannelId: activeVoiceChannelId.value,
          });
          return;
        }
        roomAnalytics.value = payload;
        roomAnalyticsLoading.value = false;
        webrtcLog('analytics', 'voice_room_analytics received', {
          channelId: payload.channel_id,
          error: payload.error ?? null,
          generatedAt: payload.generated_at ?? null,
          summary: payload.summary ?? null,
          participants: (payload.participants || []).map((participant: any) => ({
            username: participant.username,
            connectionIp: participant.connection_ip,
            reportAgeMs: participant.client_report_age_ms,
            reportStale: participant.client_report_stale,
            clientTransports: participant.client?.transports?.length ?? 0,
            serverTransports: participant.server?.transports?.length ?? 0,
            producers: participant.server?.producers?.length ?? 0,
            consumers: participant.server?.consumers?.length ?? 0,
          })),
        });
        break;
        
      case 'media_demand': {
        if (payload.channel_id !== activeVoiceChannelId.value) return;
        const publication = [producer.value, screenProducer.value, screenAudioProducer.value, cameraProducer.value]
          .find(item => item?.offerId === payload.offer_id);
        void publication?.setDemand(payload.enabled, payload.codecs);
        break;
      }

      case 'media_offer': {
        if (payload.channel_id !== activeVoiceChannelId.value || payload.user_id === chatStore.currentUser?.id) return;
        const source = resolveMediaSource(payload.source);
        const key = `${payload.user_id}:${source}`;
        const previous = offers.get(key);
        if (payload.available) {
          if (previous?.id === payload.offer_id) break;
          if (previous) releaseOffer(previous);
          const placeholder = source === 'screen' || source === 'camera' ? new MediaStream() : undefined;
          offers.set(key, { id: payload.offer_id, userId: payload.user_id, source, requested: false, placeholder });
          if (source === 'screen') playScreenShareNotificationSound();
        } else if (previous && previous.id === payload.offer_id) {
          releaseOffer(previous);
          offers.delete(key);
        }
        break;
      }

      case 'new_producer': {
        webrtcLog('consume', 'received new_producer', {
          channelId: payload?.channel_id ?? null,
          producerId: payload?.producer_id ?? null,
          userId: payload?.user_id ?? null,
          kind: payload?.kind ?? null,
          source: payload?.source ?? null,
          hasDevice: Boolean(device.value),
          hasRecvTransport: Boolean(recvTransport.value),
        });
        if (payload.channel_id !== activeVoiceChannelId.value || !device.value || !recvTransport.value) return;

        const producerId = payload.producer_id as string;
        const source = resolveMediaSource(payload.source, payload.kind);
        if (payload.offer_id) {
          const offer = offers.get(`${payload.user_id}:${source}`);
          if (!offer?.requested || offer.id !== payload.offer_id) return;
          offer.producerId = producerId;
        }
        producerToUser.set(producerId, payload.user_id);
        producerToSource.set(producerId, source);

        if (source === 'camera' && isDriveChannel.value && !cameraReceivingEnabled.value) {
          webrtcLog('consume', 'deferring camera producer subscription (drive receiving disabled)', { producerId, source });
          cameraProducersPendingSubscription.add(producerId);
          break;
        }
        cameraProducersPendingSubscription.delete(producerId);
        if (pendingConsumerProducerIds.has(producerId)
          || [...consumerToProducer.values()].includes(producerId)) {
          webrtcLog('consume', 'skipping duplicate producer subscribe', { producerId, source });
          break;
        }
        pendingConsumerProducerIds.add(producerId);
        
        webrtcLog('consume', 'sending consume request', {
          channelId: payload.channel_id,
          transportId: recvTransport.value.id,
          producerId,
          source,
          kind: payload.kind,
        });
        chatStore.send('consume', {
          channel_id: payload.channel_id,
          transport_id: recvTransport.value.id,
          producer_id: producerId,
          rtpCapabilities: receivableRtpCapabilities(device.value.recvRtpCapabilities)
        });
        break;
      }
        
      case 'consumed':
        if (payload.channel_id !== activeVoiceChannelId.value || !recvTransport.value) {
          webrtcWarn('consume', 'ignoring consumed for inactive channel or missing recv transport', {
            channelId: payload?.channel_id ?? null,
            activeChannelId: activeVoiceChannelId.value,
            hasRecvTransport: Boolean(recvTransport.value),
          });
          return;
        }

        webrtcLog('consume', 'received consumed payload', {
          channelId: payload.channel_id,
          transportId: recvTransport.value.id,
          consumerId: payload?.id ?? null,
          producerId: payload?.producer_id ?? null,
          kind: payload?.kind ?? null,
          source: payload?.source ?? null,
          type: payload?.type ?? null,
          simulcastLayers: payload?.simulcast?.spatialLayers ?? null,
          producerPaused: payload?.producerPaused ?? null,
          rtpParameters: {
            codecs: (payload?.rtpParameters?.codecs || []).map((codec: any) => codec?.mimeType),
            encodings: (payload?.rtpParameters?.encodings || []).map((encoding: any) => ({
              ssrc: encoding?.ssrc ?? null,
              rid: encoding?.rid ?? null,
            })),
            mid: payload?.rtpParameters?.mid ?? null,
          },
        });
        
        try {
          const consumer = await recvTransport.value.consume({
            id: payload.id,
            producerId: payload.producer_id,
            kind: payload.kind,
            rtpParameters: payload.rtpParameters,
          });
          if (!pendingConsumerProducerIds.has(payload.producer_id) || !producerToUser.has(payload.producer_id)) {
            consumer.close();
            chatStore.send('close_consumer', { channel_id: payload.channel_id, consumer_id: consumer.id });
            return;
          }
          applyLowLatencyVideoReceiveHints(consumer);

          pendingConsumerProducerIds.delete(payload.producer_id);
          consumers.value.set(consumer.id, consumer);
          consumerToProducer.set(consumer.id, payload.producer_id);

          const remoteUserId = producerToUser.get(payload.producer_id);
          const remoteSource = producerToSource.get(payload.producer_id) || resolveMediaSource(payload.source, payload.kind);
          const simulcastInfo = normalizeSimulcastVideoInfo(payload?.simulcast);
          if (consumer.kind === 'video' && simulcastInfo && simulcastInfo.spatialLayers > 1) {
            const controller = new AdaptiveVideoQualityController(consumer.id, simulcastInfo);
            const initial = controller.limitToViewport(videoViewport(visibleVideoTiles.value.get(`${remoteUserId}:${remoteSource}`)));
            if (initial) chatStore.send('set_preferred_layers', {
              channel_id: payload.channel_id, consumer_id: consumer.id,
              spatial_layer: initial.spatialLayer, temporal_layer: initial.temporalLayer
            });
            if (payload?.currentLayers) {
              controller.setActualLayers(payload.currentLayers);
            }
            adaptiveVideoControllers.set(consumer.id, controller);
            webrtcLog('simulcast', 'adaptive video controller initialized', {
              channelId: payload.channel_id,
              consumerId: consumer.id,
              producerId: payload.producer_id,
              remoteUserId: remoteUserId ?? null,
              remoteSource,
              spatialLayers: simulcastInfo.spatialLayers,
              temporalLayers: simulcastInfo.temporalLayers,
              layers: simulcastInfo.layers.map((layer) => ({
                rid: layer.rid,
                width: layer.width,
                height: layer.height,
                frameRate: layer.frameRate,
                targetBitrate: layer.targetBitrate,
                maxBitrate: layer.maxBitrate
              }))
            });
          }

          webrtcLog('consume', 'consumer created', {
            channelId: payload.channel_id,
            consumerId: consumer.id,
            producerId: payload.producer_id,
            remoteUserId: remoteUserId ?? null,
            remoteSource,
            kind: consumer.kind,
            paused: consumer.paused,
            track: {
              id: consumer.track.id,
              kind: consumer.track.kind,
              label: consumer.track.label,
              enabled: consumer.track.enabled,
              muted: consumer.track.muted,
              readyState: consumer.track.readyState,
              settings: consumer.track.getSettings?.() ?? null,
            },
          });

          consumer.on('transportclose', () => {
            webrtcWarn('consume', 'consumer transportclose', {
              consumerId: consumer.id,
              producerId: payload.producer_id,
              remoteSource,
            });
          });
          consumer.on('trackended', () => {
            webrtcWarn('consume', 'consumer trackended', {
              consumerId: consumer.id,
              producerId: payload.producer_id,
              remoteSource,
            });
          });
          if (typeof consumer.track.addEventListener === 'function') {
            consumer.track.addEventListener('mute', () => {
              webrtcWarn('consume', 'remote track muted', {
                consumerId: consumer.id,
                producerId: payload.producer_id,
                remoteSource,
                kind: consumer.track.kind,
                readyState: consumer.track.readyState,
              });
            });
            consumer.track.addEventListener('unmute', () => {
              webrtcLog('consume', 'remote track unmuted', {
                consumerId: consumer.id,
                producerId: payload.producer_id,
                remoteSource,
                kind: consumer.track.kind,
                readyState: consumer.track.readyState,
              });
            });
            consumer.track.addEventListener('ended', () => {
              webrtcWarn('consume', 'remote track ended', {
                consumerId: consumer.id,
                producerId: payload.producer_id,
                remoteSource,
                kind: consumer.track.kind,
                readyState: consumer.track.readyState,
              });
            });
          }

          if (remoteSource === 'screen' && remoteUserId) {
            for (const [existingConsumerId, existingProducerId] of consumerToProducer.entries()) {
              if (existingConsumerId === consumer.id) continue;
              if (existingProducerId !== payload.producer_id) continue;
              closeConsumer(existingConsumerId, 'duplicate screen consumer for same producer');
            }
          }

          consumer.on('producerclose', () => {
            webrtcWarn('consume', 'consumer producerclose', {
              consumerId: consumer.id,
              producerId: payload.producer_id,
              remoteSource,
            });
            closeConsumer(consumer.id, 'producerclose event');
            pendingConsumerProducerIds.delete(payload.producer_id);
            removeUserScreenByProducer(payload.producer_id);
            removeUserCameraByProducer(payload.producer_id);
            producerToUser.delete(payload.producer_id);
            producerToSource.delete(payload.producer_id);
            remoteStreams.value = new Map(remoteStreams.value);
          });
          
          const stream = new MediaStream();
          stream.addTrack(consumer.track);

          if (remoteSource === 'screen' && payload.kind === 'video') {
            consumer.track.onended = () => {
              closeConsumer(consumer.id, 'remote screen track ended');
              if (remoteUserId) {
                deleteUserScreenStream(remoteUserId);
              }
              remoteStreams.value = new Map(remoteStreams.value);
            };
            } else if (remoteSource === 'camera' && payload.kind === 'video') {
              consumer.track.onended = () => {
                closeConsumer(consumer.id, 'remote camera track ended');
                if (remoteUserId) removeUserCameraByProducer(payload.producer_id);
                remoteStreams.value = new Map(remoteStreams.value);
              };
            }

          if (remoteUserId) {
            if (remoteSource === 'screen' && payload.kind === 'video') {
              if (!offers.has(`${remoteUserId}:screen`) && !screenShareNotificationProducerIds.has(payload.producer_id)) {
                screenShareNotificationProducerIds.add(payload.producer_id);
                playScreenShareNotificationSound();
              }
              setUserScreenStream(remoteUserId, stream);
            } else if (remoteSource === 'camera' && payload.kind === 'video') {
              setUserCameraStream(remoteUserId, stream);
            } else if (payload.kind === 'audio') {
              addSpeakingDetector(consumer.id, remoteUserId, stream);
            }
          }

          // Store the stream with the producer ID or user ID
          // We don't have the user ID here easily, so we'll just use consumer ID
          remoteStreams.value.set(consumer.id, stream);
          
          // Play audio
          if (payload.kind === 'audio') {
            const audio = new Audio();
            audio.srcObject = stream;
            audio.autoplay = true;
            applyElementVolume(audio, outputVolume.value / 100, isDeafened.value);
            await applyOutputSettingsToAudioElement(audio as AudioElementWithSinkId);
            if (isScreenAudioSource(remoteSource, payload.kind) && remoteUserId) {
              if (!screenAudioConsumersByUser.has(remoteUserId)) {
                screenAudioConsumersByUser.set(remoteUserId, new Set());
              }
              screenAudioConsumersByUser.get(remoteUserId)!.add(consumer.id);
            } else if (remoteSource === 'mic' && remoteUserId) {
              if (!voiceAudioConsumersByUser.has(remoteUserId)) {
                voiceAudioConsumersByUser.set(remoteUserId, new Set());
              }
              voiceAudioConsumersByUser.get(remoteUserId)!.add(consumer.id);
            }
            audio.play()
              .then(() => {
                webrtcLog('audio', 'remote audio playback started', {
                  consumerId: consumer.id,
                  remoteSource,
                  remoteUserId: remoteUserId ?? null,
                  volume: audio.volume,
                  muted: audio.muted,
                });
              })
              .catch(e => {
                webrtcError('audio', 'remote audio playback failed', {
                  consumerId: consumer.id,
                  remoteSource,
                  remoteUserId: remoteUserId ?? null,
                  error: e,
                });
              });
            audioElements.set(consumer.id, audio);

            if (isScreenAudioSource(remoteSource, payload.kind) && remoteUserId) {
              applyScreenStreamAudioState(remoteUserId);
            } else if (remoteSource === 'mic' && remoteUserId) {
              applyVoiceParticipantAudioState(remoteUserId);
            }
          }
          
          // Trigger reactivity
          remoteStreams.value = new Map(remoteStreams.value);
          if (remoteSource === 'camera' && isDriveChannel.value && !cameraReceivingEnabled.value) {
            consumer.track.enabled = false;
          } else {
            webrtcLog('consume', 'sending resume_consumer', {
              channelId: payload.channel_id,
              consumerId: consumer.id,
              producerId: payload.producer_id,
            });
            chatStore.send('resume_consumer', {
              channel_id: payload.channel_id,
              consumer_id: consumer.id
            });
          }
        } catch (error) {
          pendingConsumerProducerIds.delete(payload.producer_id);
          failSubscription(payload.producer_id);
          chatStore.send('close_consumer', { channel_id: payload.channel_id, consumer_id: payload.id });
          webrtcError('consume', 'Failed to consume', {
            channelId: payload?.channel_id ?? null,
            payload: {
              id: payload?.id ?? null,
              producer_id: payload?.producer_id ?? null,
              kind: payload?.kind ?? null,
              source: payload?.source ?? null,
            },
            error,
          });
        }
        break;

      case 'consumer_layers_changed': {
        if (payload?.channel_id !== activeVoiceChannelId.value) return;
        const controller = adaptiveVideoControllers.get(payload?.consumer_id);
        if (!controller) return;
        controller.setActualLayers(payload?.layers ?? null);
        webrtcLog('simulcast', 'consumer layers changed', {
          channelId: payload.channel_id,
          consumerId: payload.consumer_id,
          layers: payload.layers ?? null,
          preferredLayers: controller.preferredLayers
        });
        break;
      }

      case 'producer_active_layers': {
        if (payload?.channel_id !== activeVoiceChannelId.value) return;
        const producerId = typeof payload?.producer_id === 'string' ? payload.producer_id : '';
        if (!producerId) return;
        const activeSpatialLayers = normalizeActiveSpatialLayers(payload?.spatial_layers);
        webrtcLog('simulcast', 'producer active layers updated', {
          channelId: payload.channel_id,
          producerId,
          spatialLayers: activeSpatialLayers
        });
        handleProducerActiveLayersMessage(producerId, activeSpatialLayers);
        break;
      }

      case 'producer_simulcast_updated': {
        if (payload?.channel_id !== activeVoiceChannelId.value) return;
        const simulcastInfo = normalizeSimulcastVideoInfo(payload?.simulcast);
        if (!simulcastInfo) return;
        for (const [consumerId, producerId] of consumerToProducer.entries()) {
          if (producerId !== payload.producer_id) continue;
          const controller = adaptiveVideoControllers.get(consumerId);
          if (controller) {
            controller.updateInfo(simulcastInfo);
          }
        }
        webrtcLog('simulcast', 'producer simulcast metadata updated', {
          channelId: payload.channel_id,
          producerId: payload.producer_id,
          spatialLayers: simulcastInfo.spatialLayers,
          temporalLayers: simulcastInfo.temporalLayers
        });
        break;
      }

      case 'producer_closed': {
        if (payload.channel_id !== activeVoiceChannelId.value) return;

        const producerId = payload.producer_id as string;
        const source = producerToSource.get(producerId)
          || (payload.source ? resolveMediaSource(payload.source, payload.kind) : null);

        webrtcLog('consume', 'producer_closed notification', {
          channelId: payload.channel_id,
          producerId,
          source,
          userId: payload.user_id
        });

        const consumerIdsToClose: string[] = [];
        for (const [consumerId, mappedProducerId] of consumerToProducer.entries()) {
          if (mappedProducerId === producerId) {
            consumerIdsToClose.push(consumerId);
          }
        }

        for (const consumerId of consumerIdsToClose) {
          closeConsumer(consumerId, `producer_closed notification (${producerId})`);
        }

        screenShareNotificationProducerIds.delete(producerId);
        cameraProducersPendingSubscription.delete(producerId);
        pendingConsumerProducerIds.delete(producerId);
        // A late error about this producer must not end the subscription its replacement needs.
        for (const offer of offers.values()) if (offer.producerId === producerId) offer.producerId = undefined;

        // Our own share goes on without viewers, so its preview stays.
        const isOwn = payload.user_id === chatStore.currentUser?.id;
        if (source === 'screen') {
          if (!producerToSource.has(producerId) && payload.user_id && !isOwn) {
            deleteUserScreenStream(payload.user_id as string);
          }
          removeUserScreenByProducer(producerId);
        } else if (source === 'camera') {
          if (!producerToSource.has(producerId) && payload.user_id && !isOwn) {
            deleteUserCameraStream(payload.user_id as string);
          }
          removeUserCameraByProducer(producerId);
        }

        producerToUser.delete(producerId);
        producerToSource.delete(producerId);
        remoteStreams.value = new Map(remoteStreams.value);
        break;
      }
    }
  };

  // Register listener
  chatStore.addMessageListener(handleMessage);

  // The server has stopped sending what is no longer allowed, so nothing should be captured for it either.
  onServerEvent('channel_permissions', () => {
    if (!activeVoiceChannelId.value) return;
    if (screenProducer.value && !canShareScreen.value) stopScreenShare();
    if (cameraProducer.value && !canShareCamera.value) stopCameraShare();
  });

  // Keep the screen awake while in a call or waiting to reconnect to one
  const { enable: enableWakeLock, disable: disableWakeLock } = useWakeLock();
  watch([activeVoiceChannelId, lastActiveVoiceChannelId], ([activeId, lastActiveId]) => {
    if (activeId || lastActiveId) {
      enableWakeLock();
    } else {
      disableWakeLock();
    }
  });

  watch([isMuted, isDeafened], () => {
    recomputeSpeakingUsers();
  });

  // Watch for websocket disconnects to clean up voice state
  watch(() => chatStore.isConnected, (isConnected) => {
    if (!isConnected) {
      if (chatStore.lastDisconnectWasIntentional) {
        leaveVoiceChannel();
      } else if (activeVoiceChannelId.value) {
        lastActiveVoiceChannelId.value = activeVoiceChannelId.value;
        // Preserve the camera capture so an in-progress track recording keeps running.
        leaveVoiceChannel({ preserveCameraCapture: true });
      }
      channelParticipants.value = new Map();
      callStartedAt.value = new Map();
    }
  }, { flush: 'sync' });

  // Do not look for the call of the previous server on the next one.
  watch(() => chatStore.activeConnectionId, (id) => {
    if (!id) leaveVoiceChannel();
  }, { flush: 'sync' });

  watch(() => chatStore.users, () => {
    voiceParticipants.value = normalizeParticipants(voiceParticipants.value);

    const refreshedParticipants = new Map<string, any[]>();
    for (const [channelId, users] of channelParticipants.value.entries()) {
      refreshedParticipants.set(channelId, normalizeParticipants(users));
    }

    channelParticipants.value = refreshedParticipants;
  });

  return {
    activeVoiceChannelId,
    isDriveChannel,
    canShareCamera,
    canShareScreen,
    voiceParticipants,
    channelParticipants,
    callStartedAt,
    getCallStartedAt,
    speakingUserIds,
    localStream,
    sendTransport,
    recvTransport,
    micBitrate,
    usesTalkKey,
    applyOutputSettingsToAudioElement,
    remoteStreams,
    userScreenStreams: listedStreams('screen'),
    userCameraStreams: listedStreams('camera'),
    screenShareStream,
    screenShareError,
    screenProducer,
    cameraProducer,
    cameraShareError,
    cameraShareStarting,
    cameraChoices,
    chooseCamera,
    cameraShareDetached,
    cameraShareRotation,
    cameraSharePreviewing,
    cameraSharePreviewStream,
    confirmCameraRotation,
    cancelCameraRotation,
    rotateCamera,
    ping,
    bandwidth,
    pingHistory,
    connectionQuality,
    roomAnalytics,
    roomAnalyticsLoading,
    requestRoomAnalytics,
    isMuted,
    isDeafened,
    screenStreamMuteState,
    screenStreamPreferenceState,
    cameraStreamPreferenceState,
    cameraResolutions,
    screenStreamVolumeState,
    voiceParticipantMuteState,
    voiceParticipantVolumeState,
    availableInputDevices,
    availableOutputDevices,
    selectedInputDeviceId,
    selectedOutputDeviceId,
    inputVolume,
    outputVolume,
    voiceSettings,
    micMeter,
    micWarning,
    talking,
    canSelectOutputDevice,
    joinVoiceChannel,
    leaveVoiceChannel,
    isUserSpeaking,
    isScreenStreamMuted,
    getScreenStreamVolume,
    setScreenStreamVolume,
    setScreenStreamMuted,
    getScreenStreamPreference,
    getScreenStreamFps,
    getScreenStreamResolution,
    getScreenNativeResolution,
    getCameraStreamPreference,
    getCameraStreamFps,
    getCameraStreamResolution,
    isVoiceParticipantMuted,
    getVoiceParticipantVolume,
    setVoiceParticipantVolume,
    setVoiceParticipantMuted,
    setScreenStreamFps,
    setScreenStreamResolution,
    setCameraStreamFps,
    setCameraStreamResolution,
    toggleMute,
    toggleDeafen,
    startScreenShare,
    stopScreenShare,
    startCameraShare,
    stopCameraShare,
    setCameraReceivingEnabled,
    initAudioSystem,
    refreshAudioDevices,
    setInputDevice,
    setOutputDevice,
    setInputVolume,
    setOutputVolume,
    refreshActiveLocalAudio
  };
});
