import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor';
import rnWorklet from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import url from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import voiceSource from './vadSoftGateProcessor.js?raw';
import bridgeSource from './deepFilterProcessor.js?raw';
import { profiles, type VoiceSettings } from './voiceSettings';

export type Meter = { input: number; output: number; peak: number; floor: number; threshold: number; open: boolean };

async function addModule(context: AudioContext, source: string) {
  const uri = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
  try { await context.audioWorklet.addModule(uri); }
  finally { URL.revokeObjectURL(uri); }
}

function parameters(v: VoiceSettings, gain: number) {
  const { floor, margin } = profiles[v.profile];
  return { floor, margin, gate: v.gate, threshold: v.threshold, adaptive: v.adaptive,
    raw: v.profile === 'Studio', activity: v.mode === 'Voice activity', pushToTalk: v.mode === 'Push to talk',
    leveling: v.leveling, volume: gain / 100 };
}

export async function openMicrophone(device: string, v: VoiceSettings, gain: number,
  onMeter: (meter: Meter) => void, warn: (message: string) => void, signal: AbortSignal) {
  signal.throwIfAborted();
  const raw = v.profile === 'Studio';
  const input = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: device === 'default' ? undefined : { exact: device },
    sampleRate: { ideal: 48000 }, channelCount: { ideal: 1 },
    echoCancellation: !raw && v.echo, noiseSuppression: false, autoGainControl: false
  } });
  let context: AudioContext | undefined;
  let output = input;
  let worker: Worker | undefined;
  let rn: RnnoiseWorkletNode | undefined;
  let meter: AudioWorkletNode | undefined;
  let closed = false;
  function destroy() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', destroy);
    input.getTracks().forEach(t => t.stop());
    output.getTracks().forEach(t => t.stop());
    worker?.terminate();
    meter?.port.close();
    rn?.destroy();
    void context?.close();
  }
  signal.addEventListener('abort', destroy, { once: true });
  try {
    signal.throwIfAborted();
    try { context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); }
    catch { context = new AudioContext({ latencyHint: 'interactive' }); }
    const ctx = context;
    await ctx.resume();
    await addModule(ctx, voiceSource);
    signal.throwIfAborted();
    const source = ctx.createMediaStreamSource(input);
    const settings = { channelCount: 1, channelCountMode: 'explicit' as const, outputChannelCount: [1] };
    const voice = meter = new AudioWorkletNode(ctx, 'roguecord-voice', {
      ...settings, numberOfInputs: 2, processorOptions: parameters(v, gain)
    });
    voice.port.onmessage = event => onMeter(event.data);
    voice.onprocessorerror = () => warn('Audio processor stopped. Reconnect your microphone.');
    source.connect(voice, 0, 1);
    if (raw) {
      source.connect(voice);
      // The meter is a side branch; the original track goes straight to the producer.
      voice.connect(ctx.createMediaStreamDestination());
    } else {
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = profiles[v.profile].highPass;
      filter.Q.value = 20 * Math.log10(Math.SQRT1_2);
      source.connect(filter);
      let denoiser: AudioWorkletNode | undefined;
      const bypass = () => {
        if (closed) return;
        worker?.terminate();
        denoiser?.disconnect();
        filter.disconnect();
        filter.connect(voice);
        warn(`${v.engine} unavailable. Noise suppression is off. Try another engine.`);
      };
      try {
        if (v.engine !== 'Off' && ctx.sampleRate !== 48000) throw Error('48 kHz required');
        if (v.engine === 'DeepFilterNet') {
          await addModule(ctx, bridgeSource);
          signal.throwIfAborted();
          const thread = worker = new Worker(new URL('./deepFilter.worker.ts', import.meta.url), { type: 'module' });
          const { port1, port2 } = new MessageChannel();
          const size = await new Promise<number>((resolve, reject) => {
            const cancel = () => { clearTimeout(timer); reject(signal.reason); };
            const clear = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
            const timer = setTimeout(() => { clear(); reject(Error('Model load timed out')); }, 15000);
            signal.addEventListener('abort', cancel, { once: true });
            thread.onerror = () => { clear(); reject(Error('Worker failed')); };
            thread.onmessage = ({ data }) => {
              clear();
              if (Number.isInteger(data) && data > 0) resolve(data);
              else reject(Error(String(data)));
            };
            thread.postMessage(port1, [port1]);
          });
          thread.onerror = bypass;
          denoiser = new AudioWorkletNode(ctx, 'roguecord-deep-filter', { ...settings, processorOptions: { size } });
          denoiser.port.postMessage(port2, [port2]);
          denoiser.port.onmessage = bypass;
        } else if (v.engine === 'RNNoise') {
          const [wasmBinary] = await Promise.all([loadRnnoise({ url, simdUrl }), ctx.audioWorklet.addModule(rnWorklet)]);
          signal.throwIfAborted();
          denoiser = rn = new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
          rn.channelCount = 1;
          rn.channelCountMode = 'explicit';
        }
        if (denoiser) {
          denoiser.onprocessorerror = bypass;
          filter.connect(denoiser).connect(voice);
        } else filter.connect(voice);
      } catch (error) {
        signal.throwIfAborted();
        console.warn('Denoiser initialization failed', error);
        bypass();
      }
      const destination = ctx.createMediaStreamDestination();
      destination.channelCount = 1;
      voice.connect(destination);
      output = destination.stream;
    }
    signal.throwIfAborted();
  } catch (error) {
    if (!raw || signal.aborted) { destroy(); throw error; }
    warn('Studio capture active. Meter unavailable.');
  }
  return { input, output, destroy, update: (next: VoiceSettings, volume: number) => meter?.port.postMessage(parameters(next, volume)) };
}

/** Takes the default microphone if the chosen one is missing and the member allows that. */
export async function openChosenMicrophone(...[device, v, gain, onMeter, warn, signal]: Parameters<typeof openMicrophone>) {
  try { return await openMicrophone(device, v, gain, onMeter, warn, signal); }
  catch (error) {
    if (signal.aborted || !v.fallback || device === 'default' ||
      !(error instanceof DOMException && ['OverconstrainedError', 'NotFoundError'].includes(error.name))) throw error;
    warn('Selected microphone unavailable. Using the system default.');
    return openMicrophone('default', v, gain, onMeter, warn, signal);
  }
}

export type Microphone = Awaited<ReturnType<typeof openMicrophone>>;
