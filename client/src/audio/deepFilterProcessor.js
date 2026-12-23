const MIN_FRAMES = 2;
const MAX_FRAMES = 6;
const MAX_PENDING = 12;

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
    // Frames to collect before playing. Grows when a busy machine lets the queue run dry.
    this.target = MIN_FRAMES;
    this.surplus = 0;
    this.last = 0;
    this.level = 0;
    this.fadeStep = 1 / (sampleRate * 0.004);
    this.port.onmessage = ({ data: port }) => {
      this.worker = port;
      port.onmessage = ({ data }) => {
        this.pending--;
        if (this.queue.length < MAX_PENDING) this.queue.push(data);
      };
    };
  }

  // Work off the delay a stall left behind by blending two frames into one.
  trim() {
    this.surplus = this.queue.length > this.target ? this.surplus + 1 : 0;
    if (this.surplus < 25) return;
    this.surplus = 0;
    const from = this.queue.shift();
    const to = this.queue[0];
    for (let i = 0; i < to.length; i++) to[i] = from[i] + (to[i] - from[i]) * (i + 1) / to.length;
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    if (!input || !this.worker) return true;
    const output = outputs[0][0];
    for (let i = 0; i < input.length; i++) {
      this.frame[this.pos++] = input[i];
      if (this.pos === this.frame.length) {
        this.pos = 0;
        if (this.pending < MAX_PENDING) {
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
      if (!this.playing && this.queue.length >= this.target) this.playing = true;
      if (!this.playing) {
        // A hard cut to silence is a click, and several in a row sound robotic.
        this.level = Math.max(0, this.level - this.fadeStep);
        output[i] = this.last * this.level;
        continue;
      }
      this.level = Math.min(1, this.level + this.fadeStep);
      this.last = this.queue[0][this.offset++];
      output[i] = this.last * this.level;
      if (this.offset === this.queue[0].length) {
        this.queue.shift();
        this.offset = 0;
        this.playing = this.queue.length > 0;
        if (this.playing) this.trim();
        else {
          this.target = Math.min(MAX_FRAMES, this.target + 1);
          this.surplus = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('roguecord-deep-filter', DeepFilterBridge);
