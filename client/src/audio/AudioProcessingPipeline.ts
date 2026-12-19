import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import vadSoftGateProcessorSource from './vadSoftGateProcessor.js?raw';
import { webrtcLog, webrtcWarn } from '../utils/webrtcDiagnostics';

const TARGET_SAMPLE_RATE_HZ = 48000;
const HIGH_PASS_FREQUENCY_HZ = 60;
const HIGH_PASS_Q_DB = 20 * Math.log10(Math.SQRT1_2); // Butterworth response
const GATE_PROCESSOR_NAME = 'roguecord-vad-soft-gate';
const GATE_FLOOR_GAIN = 0.08;
const GATE_CLOSE_THRESHOLD_RATIO = 0.65;
const LEVEL_METER_INTERVAL_MS = 50;
const LEVEL_METER_FLOOR_DB = -60;
const LEVEL_METER_CEIL_DB = 0;
const GATE_THRESHOLD_MIN_DB = -60;
const GATE_THRESHOLD_MAX_DB = -18;
const AGC_TARGET_RMS = 0.08;
const AGC_MIN_ACTIVATION_RMS = 0.006;
const AGC_MIN_GAIN = 0.5;
const AGC_MAX_GAIN = 2;
const AGC_SMOOTHING_FACTOR = 0.08;
const AGC_TIME_CONSTANT_SECONDS = 0.4;
const LIMITER_THRESHOLD_DB = -3;
const LIMITER_KNEE_DB = 0;
const LIMITER_RATIO = 20;
const LIMITER_ATTACK_SECONDS = 0.002;
const LIMITER_RELEASE_SECONDS = 0.12;

export type AudioProcessingPipelineOptions = {
  sourceStream: MediaStream;
  inputGain: number;
  neuralNoiseSuppressionEnabled: boolean;
  autoGainControlEnabled: boolean;
  gateEnabled: boolean;
  gateThresholdPercent: number;
  onLevel?: (level: number) => void;
};

type LoadedWorkletResources = {
  denoiserBinary: ArrayBuffer | null;
  vadGateModuleLoaded: boolean;
};

let denoiserBinaryPromise: Promise<ArrayBuffer> | null = null;

const loadDenoiserBinary = () => {
  if (!denoiserBinaryPromise) {
    denoiserBinaryPromise = loadRnnoise({ url: rnnoiseWasmUrl, simdUrl: rnnoiseSimdUrl }).catch((error) => {
      denoiserBinaryPromise = null;
      throw error;
    });
  }
  return denoiserBinaryPromise;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export const gateThresholdPercentToRms = (thresholdPercent: number) => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(thresholdPercent) ? thresholdPercent : 35));
  const thresholdDb = GATE_THRESHOLD_MIN_DB
    + (clamped / 100) * (GATE_THRESHOLD_MAX_DB - GATE_THRESHOLD_MIN_DB);
  return 10 ** (thresholdDb / 20);
};

const createAudioContext = () => {
  try {
    return new AudioContext({ sampleRate: TARGET_SAMPLE_RATE_HZ, latencyHint: 'interactive' });
  } catch (error) {
    webrtcWarn('audio', '48 kHz AudioContext unavailable; using default sample rate', { error });
    return new AudioContext({ latencyHint: 'interactive' });
  }
};

const supportsRnnoise = (context: AudioContext) => {
  return context.sampleRate === TARGET_SAMPLE_RATE_HZ
    && typeof AudioWorkletNode !== 'undefined'
    && typeof context.audioWorklet?.addModule === 'function';
};

const addVadGateWorkletModule = async (context: AudioContext) => {
  const blob = new Blob([vadSoftGateProcessorSource], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
};

export class AudioProcessingPipeline {
  readonly context: AudioContext;
  readonly outputStream: MediaStream;
  readonly outputTrack: MediaStreamTrack;
  readonly sampleRate: number;

  private readonly sourceStream: MediaStream;
  private readonly sourceNode: MediaStreamAudioSourceNode;
  private readonly highPassNode: BiquadFilterNode;
  private readonly denoiserNode: RnnoiseWorkletNode | null;
  private readonly gateNode: AudioWorkletNode | null;
  private readonly analyserNode: AnalyserNode;
  private readonly agcGainNode: GainNode;
  private readonly inputGainNode: GainNode;
  private readonly limiterNode: DynamicsCompressorNode;
  private readonly destinationNode: MediaStreamAudioDestinationNode;
  private readonly levelSamples: Float32Array<ArrayBuffer>;
  private readonly onLevel?: (level: number) => void;

  private neuralNoiseSuppressionEnabled: boolean;
  private autoGainControlEnabled: boolean;
  private gateEnabled: boolean;
  private gateThresholdPercent: number;
  private smoothedSpeechRms = 0;
  private meterInterval: number | null = null;
  private destroyed = false;

  static async create(options: AudioProcessingPipelineOptions): Promise<AudioProcessingPipeline> {
    const context = createAudioContext();
    try {
      let denoiserBinary: ArrayBuffer | null = null;
      if (supportsRnnoise(context)) {
        try {
          denoiserBinary = await loadDenoiserBinary();
          await context.audioWorklet.addModule(rnnoiseWorkletUrl);
        } catch (error) {
          denoiserBinary = null;
          webrtcWarn('audio', 'RNNoise unavailable; continuing without it', { error });
        }
      } else {
        webrtcWarn('audio', 'RNNoise unsupported for this audio context', {
          sampleRate: context.sampleRate
        });
      }

      let vadGateModuleLoaded = false;
      if (typeof AudioWorkletNode !== 'undefined' && typeof context.audioWorklet?.addModule === 'function') {
        try {
          await addVadGateWorkletModule(context);
          vadGateModuleLoaded = true;
        } catch (error) {
          webrtcWarn('audio', 'VAD soft gate worklet unavailable; continuing without noise gate', { error });
        }
      }

      const pipeline = new AudioProcessingPipeline(context, options, {
        denoiserBinary,
        vadGateModuleLoaded
      });
      await pipeline.resumeContext();
      return pipeline;
    } catch (error) {
      try {
        await context.close();
      } catch (_closeError) {
        // no-op
      }
      throw error;
    }
  }

  private constructor(
    context: AudioContext,
    options: AudioProcessingPipelineOptions,
    resources: LoadedWorkletResources
  ) {
    this.context = context;
    this.sampleRate = context.sampleRate;
    this.sourceStream = options.sourceStream;
    this.onLevel = options.onLevel;
    this.neuralNoiseSuppressionEnabled = options.neuralNoiseSuppressionEnabled;
    this.autoGainControlEnabled = options.autoGainControlEnabled;
    this.gateEnabled = options.gateEnabled;
    this.gateThresholdPercent = clamp(options.gateThresholdPercent, 0, 100);

    this.sourceNode = context.createMediaStreamSource(options.sourceStream);

    this.highPassNode = context.createBiquadFilter();
    this.highPassNode.type = 'highpass';
    this.highPassNode.frequency.value = HIGH_PASS_FREQUENCY_HZ;
    this.highPassNode.Q.value = HIGH_PASS_Q_DB;
    this.highPassNode.channelCount = 1;
    this.highPassNode.channelCountMode = 'explicit';
    this.highPassNode.channelInterpretation = 'speakers';

    if (resources.denoiserBinary) {
      const denoiserNode = new RnnoiseWorkletNode(context, {
        maxChannels: 1,
        wasmBinary: resources.denoiserBinary
      });
      denoiserNode.channelCount = 1;
      denoiserNode.channelCountMode = 'explicit';
      denoiserNode.channelInterpretation = 'speakers';
      this.denoiserNode = denoiserNode;
    } else {
      this.denoiserNode = null;
    }

    if (resources.vadGateModuleLoaded) {
      this.gateNode = new AudioWorkletNode(context, GATE_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers'
      });
    } else {
      this.gateNode = null;
    }

    this.analyserNode = context.createAnalyser();
    this.analyserNode.fftSize = 1024;
    this.analyserNode.smoothingTimeConstant = 0;

    this.agcGainNode = context.createGain();
    this.agcGainNode.gain.value = 1;

    this.inputGainNode = context.createGain();
    this.inputGainNode.gain.value = clamp(options.inputGain, 0, 2);

    this.limiterNode = context.createDynamicsCompressor();
    this.limiterNode.threshold.value = LIMITER_THRESHOLD_DB;
    this.limiterNode.knee.value = LIMITER_KNEE_DB;
    this.limiterNode.ratio.value = LIMITER_RATIO;
    this.limiterNode.attack.value = LIMITER_ATTACK_SECONDS;
    this.limiterNode.release.value = LIMITER_RELEASE_SECONDS;

    this.destinationNode = context.createMediaStreamDestination();
    this.destinationNode.channelCount = 1;
    this.destinationNode.channelCountMode = 'explicit';

    this.sourceNode.connect(this.highPassNode);
    this.connectSourcePath();
    this.gateNode?.connect(this.agcGainNode);
    this.agcGainNode.connect(this.inputGainNode);
    this.inputGainNode.connect(this.limiterNode);
    this.limiterNode.connect(this.destinationNode);

    this.applyGateParameters();

    const outputTrack = this.destinationNode.stream.getAudioTracks()[0];
    if (!outputTrack) {
      throw new Error('Audio processing pipeline did not produce an output track');
    }

    this.outputStream = this.destinationNode.stream;
    this.outputTrack = outputTrack;
    this.levelSamples = new Float32Array(this.analyserNode.fftSize);
    if (this.gateNode) {
      this.gateNode.port.onmessage = (event: MessageEvent) => this.handleGateLevelMessage(event);
    } else {
      this.startMeterLoop();
    }
  }

  get contextState(): AudioContextState {
    return this.context.state;
  }

  get neuralNoiseSuppressionActive(): boolean {
    return this.denoiserNode !== null && this.neuralNoiseSuppressionEnabled;
  }

  get softGateActive(): boolean {
    return this.gateNode !== null;
  }

  setInputGain(gain: number) {
    const clampedGain = clamp(Number.isFinite(gain) ? gain : 1, 0, 2);
    this.inputGainNode.gain.setTargetAtTime(clampedGain, this.context.currentTime, 0.01);
  }

  setNoiseGateEnabled(enabled: boolean) {
    if (this.gateEnabled === enabled) return;
    this.gateEnabled = enabled;
    this.applyGateParameters();
  }

  setNoiseGateThreshold(thresholdPercent: number) {
    const clampedThreshold = clamp(Number.isFinite(thresholdPercent) ? thresholdPercent : 35, 0, 100);
    if (this.gateThresholdPercent === clampedThreshold) return;
    this.gateThresholdPercent = clampedThreshold;
    this.applyGateParameters();
  }

  setNeuralNoiseSuppressionEnabled(enabled: boolean) {
    if (this.neuralNoiseSuppressionEnabled === enabled) return;
    this.neuralNoiseSuppressionEnabled = enabled;
    if (this.denoiserNode) {
      this.connectSourcePath();
    }
  }

  setAutoGainControlEnabled(enabled: boolean) {
    if (this.autoGainControlEnabled === enabled) return;
    this.autoGainControlEnabled = enabled;
    if (!enabled) {
      this.smoothedSpeechRms = 0;
      this.agcGainNode.gain.setTargetAtTime(1, this.context.currentTime, 0.05);
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.meterInterval !== null) {
      window.clearInterval(this.meterInterval);
      this.meterInterval = null;
    }

    if (this.gateNode) {
      this.gateNode.port.onmessage = null;
    }

    this.onLevel?.(0);

    const disconnectNode = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch (_error) {
        // no-op
      }
    };

    disconnectNode(this.sourceNode);
    disconnectNode(this.highPassNode);
    disconnectNode(this.denoiserNode);
    disconnectNode(this.gateNode);
    disconnectNode(this.analyserNode);
    disconnectNode(this.agcGainNode);
    disconnectNode(this.inputGainNode);
    disconnectNode(this.limiterNode);
    disconnectNode(this.destinationNode);

    try {
      this.denoiserNode?.destroy();
    } catch (_error) {
      // no-op
    }

    this.sourceStream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_error) {
        // no-op
      }
    });

    this.outputStream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_error) {
        // no-op
      }
    });

    try {
      await this.context.close();
    } catch (error) {
      webrtcWarn('audio', 'Failed to close audio pipeline context', { error });
    }
  }

  private connectSourcePath() {
    try {
      this.highPassNode.disconnect();
    } catch (_error) {
      // no-op
    }

    if (this.denoiserNode) {
      try {
        this.denoiserNode.disconnect();
      } catch (_error) {
        // no-op
      }
    }

    const pathTarget = this.gateNode ?? this.agcGainNode;

    if (this.denoiserNode && this.neuralNoiseSuppressionEnabled) {
      this.highPassNode.connect(this.denoiserNode);
      if (!this.gateNode) {
        this.denoiserNode.connect(this.analyserNode);
      }
      this.denoiserNode.connect(pathTarget);
      return;
    }

    if (!this.gateNode) {
      this.highPassNode.connect(this.analyserNode);
    }
    this.highPassNode.connect(pathTarget);
  }

  private applyGateParameters() {
    if (!this.gateNode) return;
    const openThreshold = gateThresholdPercentToRms(this.gateThresholdPercent);
    const closeThreshold = openThreshold * GATE_CLOSE_THRESHOLD_RATIO;
    const now = this.context.currentTime;

    this.gateNode.parameters.get('enabled')?.setValueAtTime(this.gateEnabled ? 1 : 0, now);
    this.gateNode.parameters.get('openThreshold')?.setValueAtTime(openThreshold, now);
    this.gateNode.parameters.get('closeThreshold')?.setValueAtTime(closeThreshold, now);
    this.gateNode.parameters.get('floorGain')?.setValueAtTime(GATE_FLOOR_GAIN, now);
  }

  private handleGateLevelMessage(event: MessageEvent) {
    if (this.destroyed) return;

    const data = event.data as { type?: unknown; rms?: unknown } | null;
    if (!data || data.type !== 'level' || typeof data.rms !== 'number' || !Number.isFinite(data.rms)) return;

    this.reportLevel(Math.max(0, data.rms));
  }

  private reportLevel(rms: number) {
    const rmsDb = 20 * Math.log10(Math.max(rms, 1e-7));
    const meterPosition = (rmsDb - LEVEL_METER_FLOOR_DB) / (LEVEL_METER_CEIL_DB - LEVEL_METER_FLOOR_DB);
    const level = Math.round(clamp(meterPosition, 0, 1) * 100);
    this.onLevel?.(level);
    this.updateAutoGain(rms);
  }

  private startMeterLoop() {
    if (this.meterInterval !== null) return;

    this.meterInterval = window.setInterval(() => {
      if (this.destroyed) return;

      this.analyserNode.getFloatTimeDomainData(this.levelSamples);

      let sumSquares = 0;
      for (let i = 0; i < this.levelSamples.length; i++) {
        const sample = this.levelSamples[i] ?? 0;
        sumSquares += sample * sample;
      }

      const rms = Math.sqrt(sumSquares / this.levelSamples.length);
      this.reportLevel(rms);
    }, LEVEL_METER_INTERVAL_MS);
  }

  private updateAutoGain(rms: number) {
    if (!this.autoGainControlEnabled) return;

    const gateOpenThreshold = gateThresholdPercentToRms(this.gateThresholdPercent);
    const activationRms = this.gateEnabled
      ? Math.max(AGC_MIN_ACTIVATION_RMS, gateOpenThreshold)
      : AGC_MIN_ACTIVATION_RMS;

    if (rms < activationRms) return;

    this.smoothedSpeechRms = this.smoothedSpeechRms === 0
      ? rms
      : this.smoothedSpeechRms + (rms - this.smoothedSpeechRms) * AGC_SMOOTHING_FACTOR;

    if (this.smoothedSpeechRms <= 0) return;

    const targetGain = clamp(AGC_TARGET_RMS / this.smoothedSpeechRms, AGC_MIN_GAIN, AGC_MAX_GAIN);
    this.agcGainNode.gain.setTargetAtTime(targetGain, this.context.currentTime, AGC_TIME_CONSTANT_SECONDS);
  }

  private async resumeContext() {
    if (this.context.state === 'suspended') {
      try {
        await this.context.resume();
      } catch (error) {
        webrtcWarn('audio', 'Failed to resume audio pipeline context', { error });
      }
    }

    webrtcLog('audio', 'audio processing pipeline initialized', {
      sampleRate: this.context.sampleRate,
      contextState: this.context.state,
      highPassFrequencyHz: HIGH_PASS_FREQUENCY_HZ,
      neuralNoiseSuppressionActive: this.neuralNoiseSuppressionActive,
      softGateActive: this.softGateActive,
      autoGainControlEnabled: this.autoGainControlEnabled
    });
  }
}
