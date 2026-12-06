/**
 * AudioWorklet 处理器：在独立音频线程中将输入流重采样为 16kHz 16-bit PCM，
 * 同时统计电平幅值回传主线程。
 */
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 1600; // 每 100ms 发送一帧 (1600 * 2 = 3200 bytes)
    this.outBuffer = new Int16Array(this.chunkSamples);
    this.outIndex = 0;
    this.phase = 0;
    this.lastSample = 0;
    this.rmsAccum = 0;
    this.rmsCount = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length || !input[0].length) {
      return true;
    }

    // 多声道时先混合为单声道
    const channels = input.length;
    const frameLen = input[0].length;
    const mono = new Float32Array(frameLen);
    for (let i = 0; i < frameLen; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += input[c][i];
      }
      const sample = sum / channels;
      mono[i] = sample;
      this.rmsAccum += sample * sample;
      this.rmsCount += 1;
    }

    // 线性插值重采样至 16kHz
    const ratio = sampleRate / this.targetRate;
    while (this.phase < frameLen) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0 ? this.lastSample : mono[idx - 1];
      const s1 = mono[idx];
      const interp = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, interp));
      this.outBuffer[this.outIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this.outIndex >= this.chunkSamples) {
        const payload = this.outBuffer.slice(0);
        const rms = this.rmsCount > 0 ? Math.sqrt(this.rmsAccum / this.rmsCount) : 0;
        this.port.postMessage({ pcm: payload.buffer, rms }, [payload.buffer]);
        this.outIndex = 0;
        this.rmsAccum = 0;
        this.rmsCount = 0;
      }

      this.phase += ratio;
    }

    this.lastSample = mono[frameLen - 1];
    this.phase -= frameLen;
    return true;
  }
}

registerProcessor('pcm-16k-processor', Pcm16kProcessor);
