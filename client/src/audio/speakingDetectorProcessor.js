const SPEAKING_THRESHOLD = 0.026;
const BLOCK_MS = 120;
const HOLD_MS = 180;

class SpeakingDetectorProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blockSampleTarget = Math.max(1, Math.round((sampleRate * BLOCK_MS) / 1000));
    this.holdSamples = Math.max(0, Math.round((sampleRate * HOLD_MS) / 1000));
    this.blockSampleCount = 0;
    this.blockSumSquares = 0;
    this.holdSamplesRemaining = 0;
    this.isSpeaking = false;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    let frameCount = 0;
    for (let channel = 0; channel < input.length; channel++) {
      const channelData = input[channel];
      if (channelData && channelData.length > frameCount) {
        frameCount = channelData.length;
      }
    }
    if (frameCount === 0) {
      return true;
    }

    for (let i = 0; i < frameCount; i++) {
      for (let channel = 0; channel < input.length; channel++) {
        const channelData = input[channel];
        if (!channelData || i >= channelData.length) continue;
        const sample = channelData[i];
        this.blockSumSquares += sample * sample;
        this.blockSampleCount++;
      }
    }

    if (this.holdSamplesRemaining > 0) {
      this.holdSamplesRemaining = Math.max(0, this.holdSamplesRemaining - frameCount);
    }

    if (this.blockSampleCount >= this.blockSampleTarget) {
      const rms = Math.sqrt(this.blockSumSquares / this.blockSampleCount);
      this.blockSampleCount = 0;
      this.blockSumSquares = 0;
      if (rms > SPEAKING_THRESHOLD) {
        this.holdSamplesRemaining = this.holdSamples;
      }
    }

    const speaking = this.holdSamplesRemaining > 0;
    if (speaking !== this.isSpeaking) {
      this.isSpeaking = speaking;
      this.port.postMessage({ type: 'speaking', speaking });
    }

    return true;
  }
}

registerProcessor('roguecord-speaking-detector', SpeakingDetectorProcessor);
