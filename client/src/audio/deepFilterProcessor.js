// Reblock render quanta into model frames. Bound both queued audio and in-flight work.
class DeepFilterBridge extends AudioWorkletProcessor {
  constructor({ processorOptions: { size } }) {
    super();
    this.frame = new Float32Array(size);
    this.pos = 0;
    this.queue = [];
    this.offset = 0;
    this.pending = 0;
    this.playing = false;
    this.overruns = 0;
    this.port.onmessage = ({ data: port }) => {
      this.worker = port;
      port.onmessage = ({ data }) => {
        this.pending--;
        if (this.queue.length < 5) this.queue.push(data);
      };
    };
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    if (!input || !this.worker) return true;
    const output = outputs[0][0];
    for (let i = 0; i < input.length; i++) {
      this.frame[this.pos++] = input[i];
      if (this.pos === this.frame.length) {
        this.pos = 0;
        if (this.pending < 5) {
          this.pending++;
          const next = new Float32Array(this.frame.length);
          this.worker.postMessage(this.frame, [this.frame.buffer]);
          this.frame = next;
          this.overruns = Math.max(0, this.overruns - 1);
        } else if ((this.overruns += 4) >= 40) {
          this.port.postMessage('overload');
          return false;
        }
      }
      if (!this.playing && this.queue.length >= 2) this.playing = true;
      if (!this.playing) continue;
      output[i] = this.queue[0][this.offset++];
      if (this.offset === this.queue[0].length) {
        this.queue.shift();
        this.offset = 0;
        this.playing = this.queue.length > 0;
      }
    }
    return true;
  }
}

registerProcessor('roguecord-deep-filter', DeepFilterBridge);
