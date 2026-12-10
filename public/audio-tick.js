class AudioTickProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.interval = Math.round(sampleRate * 0.04);
    this.frames = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.stopped = true;
    };
  }

  process(_inputs, outputs) {
    if (this.stopped) return false;
    this.frames += outputs[0]?.[0]?.length ?? 0;
    if (this.frames >= this.interval) {
      this.frames %= this.interval;
      this.port.postMessage('tick');
    }
    return true;
  }
}

registerProcessor('audio-tick', AudioTickProcessor);
