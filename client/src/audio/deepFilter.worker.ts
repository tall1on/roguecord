import { DeepFilter } from '@lofcz/deepfilternet-web';
import wasmUrl from '@lofcz/deepfilternet-web/df_bg.wasm?url';

// Transfer PCM directly between the worklet and worker, not through Vue's UI thread.
self.onmessage = async ({ data }: MessageEvent<MessagePort>) => {
  try {
    const filter = await DeepFilter.create({ wasmUrl: new URL(wasmUrl, self.location.href).href, attenuationLimit: 24 });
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
