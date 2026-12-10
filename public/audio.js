const FFT_SIZE = 2048;
const SPECTRUM_FLOOR = -92;
const SPECTRUM_CEILING = -22;

export async function listAudioInputs() {
  if (!globalThis.navigator?.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput');
}

export function createAudioInput({ onEnded, onFrame } = {}) {
  let session = null;
  const waveform = new Float32Array(FFT_SIZE);
  const frequency = new Uint8Array(FFT_SIZE / 2);
  const spectrumDecibels = new Float32Array(FFT_SIZE / 2).fill(-Infinity);
  const frame = {
    active: false, sampleRate: 48000, level: 0, rms: 0, dbfs: -120,
    waveform, frequency, spectrumDecibels,
  };

  function stop() {
    const previous = session;
    session = null;
    if (previous) releaseTicker(previous);
    if (previous?.stream) {
      for (const track of previous.stream.getTracks()) track.stop();
    }
    if (previous && previous.context.state !== 'closed') {
      void previous.context.close().catch(() => {});
    }
    waveform.fill(0);
    frequency.fill(0);
    spectrumDecibels.fill(-Infinity);
    frame.active = false;
    frame.level = 0;
    frame.rms = 0;
    frame.dbfs = -120;
  }

  function releaseTicker(entry) {
    const node = entry.ticker;
    if (!node) return;
    entry.ticker = null;
    node.port.onmessage = null;
    node.port.postMessage('stop');
    node.port.close();
    node.disconnect();
  }

  async function attachTicker(entry) {
    if (typeof onFrame !== 'function' || !entry.context.audioWorklet || !globalThis.AudioWorkletNode) return;
    try {
      await entry.context.audioWorklet.addModule(new URL('./audio-tick.js', import.meta.url));
      if (session !== entry) return;

      const node = new AudioWorkletNode(entry.context, 'audio-tick', {
        numberOfInputs: 0,
        outputChannelCount: [1],
      });
      entry.ticker = node;
      node.port.onmessage = ({ data }) => {
        if (data === 'tick' && session === entry && entry.ticker === node) onFrame();
      };
      node.addEventListener('processorerror', () => {
        if (entry.ticker === node) releaseTicker(entry);
      }, { once: true });
      // The clock has no input and produces silence. The microphone stays connected only to the analyser.
      node.connect(entry.context.destination);
    } catch {
      releaseTicker(entry);
    }
  }

  async function start(deviceId) {
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !AudioContext) {
      throw new DOMException('Микрофон недоступен. Откройте страницу через localhost.', 'NotSupportedError');
    }

    stop();
    const entry = { context: new AudioContext(), stream: null, analyser: null };
    session = entry;

    try {
      // Start both requests during the click that granted user activation.
      const resumed = entry.context.resume();
      const received = navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          channelCount: { ideal: 1 },
          autoGainControl: false,
          echoCancellation: false,
          noiseSuppression: false,
        },
      }).then((stream) => {
        if (session === entry) {
          entry.stream = stream;
        } else {
          for (const track of stream.getTracks()) track.stop();
        }
        return stream;
      });
      const [stream] = await Promise.all([received, resumed]);
      if (session !== entry) return false;

      const track = stream.getAudioTracks()[0];
      if (track?.readyState !== 'live') {
        throw new DOMException('Подключение к микрофону завершилось.', 'NotReadableError');
      }

      const analyser = entry.context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.48;
      // AnalyserNode can run with its output unconnected, so capture is never played back.
      entry.context.createMediaStreamSource(stream).connect(analyser);
      entry.analyser = analyser;
      frame.sampleRate = entry.context.sampleRate;

      track.addEventListener('ended', () => {
        if (session === entry) {
          stop();
          onEnded?.();
        }
      }, { once: true });
      void attachTicker(entry);
      return true;
    } catch (error) {
      if (session !== entry) return false;
      stop();
      throw error;
    }
  }

  function sample() {
    if (!session?.analyser) return frame;

    session.analyser.getFloatTimeDomainData(waveform);
    session.analyser.getFloatFrequencyData(spectrumDecibels);
    for (let bin = 0; bin < frequency.length; bin++) {
      const normalized = (spectrumDecibels[bin] - SPECTRUM_FLOOR) / (SPECTRUM_CEILING - SPECTRUM_FLOOR);
      frequency[bin] = Math.round(Math.max(0, Math.min(1, normalized)) * 255);
    }

    let sum = 0;
    let squares = 0;
    for (const value of waveform) {
      sum += value;
      squares += value * value;
    }

    const mean = sum / waveform.length;
    const rms = Math.sqrt(Math.max(0, squares / waveform.length - mean * mean));
    frame.active = true;
    frame.rms = rms;
    frame.dbfs = 20 * Math.log10(Math.max(rms, 1e-6));
    frame.level = Math.max(0, Math.min(1, (frame.dbfs + 60) / 48));
    return frame;
  }

  return { start, stop, sample, get active() { return Boolean(session?.analyser); } };
}
