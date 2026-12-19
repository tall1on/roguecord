const db = amplitude => 20 * Math.log10(Math.max(1e-5, amplitude));

class VoiceProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.settings = processorOptions;
    this.port.onmessage = ({ data }) => { this.settings = data; };
    this.hold = this.samples = this.inputPower = this.outputPower = this.power = this.peak = 0;
    this.gate = 0;
    this.preRoll = new Float32Array(Math.round(sampleRate * 0.016));
    this.cursor = 0;
    this.fadeStep = 1 / (sampleRate * 0.012);
    this.gain = this.limit = 1;
    this.floor = -55;
    this.history = [];
    this.attack = Math.exp(-1 / (0.002 * sampleRate));
    this.release = Math.exp(-1 / (0.16 * sampleRate));
    this.recovery = Math.exp(-1 / (0.09 * sampleRate));
  }

  process(inputs, outputs) {
    const source = inputs[0]?.[0];
    const raw = inputs[1]?.[0];
    const out = outputs[0][0];
    const s = this.settings;
    let power = 0;
    for (let i = 0; i < out.length; i++) power += (source?.[i] ?? 0) ** 2;
    const level = db(Math.sqrt(power / out.length));
    const threshold = s.adaptive ? Math.max(-60, Math.min(-30, this.floor + s.margin)) : s.threshold;
    // Detect on live audio, but let the gate open before quiet consonants reach the output.
    const buffered = !s.raw && !s.pushToTalk && (s.gate || s.activity);
    if (level >= threshold - (this.hold ? 4 : 0)) this.hold = sampleRate * 0.24 + (buffered ? this.preRoll.length : 0);
    else this.hold = Math.max(0, this.hold - out.length);
    const closing = s.activity && !this.hold;
    const target = this.hold || !s.gate ? 1 : s.floor;
    const coefficient = target > this.gate ? this.attack : this.release;
    for (let i = 0; i < out.length; i++) {
      this.gate = closing ? Math.max(0, this.gate - this.fadeStep) : target + (this.gate - target) * coefficient;
      const live = source?.[i] ?? 0;
      const sample = buffered ? this.preRoll[this.cursor] : live;
      this.preRoll[this.cursor] = buffered ? live : 0;
      if (++this.cursor === this.preRoll.length) this.cursor = 0;
      const scaled = sample * this.gate * this.gain * s.volume;
      // Immediate sample-peak protection, gradual recovery, no makeup gain.
      this.limit = Math.min(0.84 / Math.max(0.84, Math.abs(scaled)), 1 + (this.limit - 1) * this.recovery);
      out[i] = s.raw ? sample : scaled * this.limit;
      this.inputPower += (raw?.[i] ?? live) ** 2;
      this.outputPower += out[i] ** 2;
      this.peak = Math.max(this.peak, Math.abs(out[i]));
    }
    this.power += power;
    this.samples += out.length;
    if (this.samples >= sampleRate / 20) {
      const rms = Math.sqrt(this.power / this.samples);
      const speech = db(rms);
      // Lower decile of recent 50 ms windows resists short bursts and key clicks.
      this.history.push(speech);
      if (this.history.length > 80) this.history.shift();
      if (this.history.length >= 10) {
        const noise = [...this.history].sort((a, b) => a - b)[Math.floor(this.history.length / 10)];
        const estimate = Math.max(-70, Math.min(-40, noise));
        this.floor += (estimate - this.floor) * (estimate < this.floor ? 0.15 : 0.025);
      }
      if (!s.leveling) this.gain = 1;
      else if (speech > Math.max(-44, this.floor + 10) && (!s.gate || speech >= threshold)) {
        const desired = Math.min(2, Math.max(0.5, 0.08 / rms));
        if (Math.abs(db(desired / this.gain)) > 2) this.gain += (desired - this.gain) * (desired < this.gain ? 0.15 : 0.03);
      }
      this.port.postMessage({ input: db(Math.sqrt(this.inputPower / this.samples)),
        output: db(Math.sqrt(this.outputPower / this.samples)), peak: db(this.peak),
        threshold, floor: this.floor, open: this.hold > 0 });
      this.samples = this.inputPower = this.outputPower = this.peak = this.power = 0;
    }
    return true;
  }
}
registerProcessor('roguecord-voice', VoiceProcessor);
