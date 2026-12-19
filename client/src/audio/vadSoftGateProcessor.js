const HOLD_MS = 160;
const ATTACK_MS = 12;
const RELEASE_MS = 90;
const LEVEL_WINDOW_MS = 50;

class VadSoftGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'openThreshold', defaultValue: 0.02, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'closeThreshold', defaultValue: 0.013, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'floorGain', defaultValue: 0.08, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.isOpen = false;
    this.holdSamplesRemaining = 0;
    this.currentGain = 1;
    this.holdSamples = Math.round((sampleRate * HOLD_MS) / 1000);
    this.attackCoefficient = Math.exp(-1000 / (sampleRate * ATTACK_MS));
    this.releaseCoefficient = Math.exp(-1000 / (sampleRate * RELEASE_MS));
    this.levelTargetSamples = Math.max(1, Math.round((sampleRate * LEVEL_WINDOW_MS) / 1000));
    this.levelSumSquares = 0;
    this.levelSampleCount = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) {
      return true;
    }

    const frameCount = input[0] ? input[0].length : 0;
    if (frameCount === 0) {
      return true;
    }

    let sumSquares = 0;
    let sampleCount = 0;
    for (let channel = 0; channel < input.length; channel++) {
      const channelData = input[channel];
      if (!channelData) continue;
      for (let i = 0; i < channelData.length; i++) {
        const sample = channelData[i];
        sumSquares += sample * sample;
      }
      sampleCount += channelData.length;
    }
    const rms = sampleCount > 0 ? Math.sqrt(sumSquares / sampleCount) : 0;

    this.levelSumSquares += sumSquares;
    this.levelSampleCount += sampleCount;
    if (this.levelSampleCount >= this.levelTargetSamples) {
      const levelRms = Math.sqrt(this.levelSumSquares / this.levelSampleCount);
      this.levelSumSquares = 0;
      this.levelSampleCount = 0;
      this.port.postMessage({ type: 'level', rms: levelRms });
    }

    const enabled = (parameters.enabled[0] ?? 1) >= 0.5;
    const openThreshold = parameters.openThreshold[0] ?? 0.02;
    const closeThreshold = Math.min(openThreshold, parameters.closeThreshold[0] ?? openThreshold * 0.65);
    const floorGain = parameters.floorGain[0] ?? 0.08;

    let targetGain;
    if (!enabled) {
      this.isOpen = true;
      this.holdSamplesRemaining = this.holdSamples;
      targetGain = 1;
    } else {
      if (!this.isOpen) {
        if (rms >= openThreshold) {
          this.isOpen = true;
          this.holdSamplesRemaining = this.holdSamples;
        }
      } else if (rms >= closeThreshold) {
        this.holdSamplesRemaining = this.holdSamples;
      } else if (this.holdSamplesRemaining > 0) {
        this.holdSamplesRemaining = Math.max(0, this.holdSamplesRemaining - frameCount);
      } else {
        this.isOpen = false;
      }
      targetGain = this.isOpen ? 1 : floorGain;
    }

    const coefficient = targetGain > this.currentGain ? this.attackCoefficient : this.releaseCoefficient;

    for (let i = 0; i < frameCount; i++) {
      this.currentGain = targetGain + (this.currentGain - targetGain) * coefficient;
      for (let channel = 0; channel < output.length; channel++) {
        const inputChannel = input[Math.min(channel, input.length - 1)];
        const outputChannel = output[channel];
        if (!inputChannel || !outputChannel) continue;
        outputChannel[i] = inputChannel[i] * this.currentGain;
      }
    }

    return true;
  }
}

registerProcessor('roguecord-vad-soft-gate', VadSoftGateProcessor);
