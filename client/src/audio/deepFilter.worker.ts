import { DeepFilter } from '@lofcz/deepfilternet-web';
import wasmUrl from '@lofcz/deepfilternet-web/df_bg.wasm?url';
import { tuneDeepFilter } from './deepFilterModel';

async function loadModel() {
  const response = await fetch(new URL(wasmUrl, self.location.href));
  if (!response.ok) throw Error(`Model unavailable (${response.status})`);
  const wasm = new Uint8Array(await response.arrayBuffer());
  if (tuneDeepFilter(wasm) !== 2) console.warn('DeepFilterNet build not recognized; using its stock thresholds');
  return new Response(wasm, { headers: { 'Content-Type': 'application/wasm' } });
}

// Transfer PCM directly between the worklet and worker, not through Vue's UI thread.
self.onmessage = async ({ data }: MessageEvent<MessagePort>) => {
  try {
    // The package hands `wasmUrl` to wasm-bindgen, which takes a Response just as well.
    const filter = await DeepFilter.create({ wasmUrl: await loadModel() as unknown as string, attenuationLimit: 24 });
    filter.process(new Float32Array(filter.frameLength));
    data.onmessage = ({ data: frame }: MessageEvent<Float32Array>) => {
      const output = filter.process(frame);
      data.postMessage(output, [output.buffer]);
    };
    self.postMessage(filter.frameLength);
  } catch (error) {
    self.postMessage(String(error));
  }
};
