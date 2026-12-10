import { createAudioInput, listAudioInputs } from './audio.js';
import { createVisualizer } from './visualizers.js';

const byId = (id) => document.getElementById(id);
const audioInput = byId('audio-input');
const inputFeedback = byId('input-feedback');
const microphoneButton = byId('microphone-button');
const demoButton = byId('demo-button');
const sourceStatus = byId('source-status');
const stage = byId('stage');
const canvas = byId('visualizer');
const expandButton = byId('expand-button');
const levelMeter = byId('level-meter');
const levelTrack = byId('level-track');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const modes = {
  orb: 'Сфера',
  spectrum: 'Спектр',
  wave: 'Осциллограф',
};
const demoFrame = {
  level: 0,
  rms: 0,
  dbfs: -Infinity,
  active: true,
  sampleRate: 48000,
  frequency: new Uint8Array(1024),
  waveform: new Float32Array(2048),
};

let source = 'idle';
let mode = 'orb';
let pending = false;
let requestId = 0;
let enumerationId = 0;
let demoStart = 0;
let lastReadout = -Infinity;
let lastRender = -Infinity;

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const visualizer = createVisualizer(canvas);
const audio = createAudioInput({
  onEnded() {
    setSource('idle');
    showFeedback('Аудиовход отключился. Выберите устройство и подключите его снова.');
    void refreshDevices();
  },
});

const meterSegments = Array.from({ length: 28 }, () => {
  const segment = document.createElement('span');
  levelTrack.append(segment);
  return segment;
});

function showFeedback(message = '') {
  inputFeedback.textContent = message;
  inputFeedback.hidden = !message;
  if (message) audioInput.setAttribute('aria-invalid', 'true');
  else audioInput.removeAttribute('aria-invalid');
}

function renderSource() {
  const connected = source === 'mic';
  sourceStatus.parentElement.dataset.source = source;
  sourceStatus.textContent = pending ? 'Подключение…' : {
    idle: 'Вход не подключён',
    mic: 'Микрофон подключён',
    demo: 'Демосигнал',
  }[source];
  microphoneButton.setAttribute('aria-pressed', String(connected));
  microphoneButton.querySelector('span').textContent = pending
    ? 'Отменить подключение'
    : connected ? 'Выключить микрофон' : 'Включить микрофон';
  microphoneButton.querySelector('use').setAttribute('href', pending || connected ? '#icon-stop' : '#icon-mic');
  demoButton.setAttribute('aria-pressed', String(source === 'demo'));
  demoButton.querySelector('span').textContent = source === 'demo' ? 'Остановить демосигнал' : 'Демосигнал';
  demoButton.querySelector('use').setAttribute('href', source === 'demo' ? '#icon-stop' : '#icon-play');
  byId('stage-caption').textContent = {
    idle: 'Подключите микрофон или запустите демосигнал',
    mic: 'Микрофон · входной сигнал',
    demo: 'Демосигнал · синтетический источник',
  }[source];
}

function setSource(next) {
  source = next;
  lastRender = -Infinity;
  lastReadout = -Infinity;
  renderSource();
}

async function refreshDevices() {
  const id = ++enumerationId;
  try {
    const devices = await listAudioInputs();
    if (id !== enumerationId) return;
    const selected = audioInput.value;
    const defaultDevice = devices.find(({ deviceId }) => deviceId === 'default');
    const defaultLabel = defaultDevice?.label?.replace(/^Default\s*-\s*/i, '');
    const options = [new Option(defaultLabel ? `По умолчанию · ${defaultLabel}` : 'Микрофон по умолчанию', '')];
    let index = 0;
    for (const device of devices) {
      if (!device.deviceId || device.deviceId === 'default' || device.deviceId === 'communications') continue;
      options.push(new Option(device.label || `Микрофон ${++index}`, device.deviceId));
    }
    audioInput.replaceChildren(...options);
    if (options.some((option) => option.value === selected)) audioInput.value = selected;
  } catch {
    // Permission may be required before the browser exposes the list.
  }
}

function audioError(error) {
  return {
    NotAllowedError: 'Разрешите доступ к микрофону в браузере или в настройках системы.',
    NotFoundError: 'Аудиовход не найден. Подключите микрофон или выберите другое устройство.',
    NotReadableError: 'Микрофон недоступен. Проверьте подключение и доступ к устройству.',
    OverconstrainedError: 'Выбранный аудиовход недоступен. Выберите другой микрофон.',
    SecurityError: 'Браузер заблокировал доступ к микрофону.',
    NotSupportedError: 'В этом браузере нет доступа к аудиовходу. Откройте страницу через локальный сервер.',
  }[error?.name] ?? 'Не удалось подключить микрофон. Проверьте настройки аудиовхода.';
}

async function startMicrophone() {
  const id = ++requestId;
  pending = true;
  setSource('idle');
  showFeedback();
  try {
    const started = await audio.start(audioInput.value);
    if (id !== requestId) return;
    pending = false;
    setSource(started ? 'mic' : 'idle');
    if (started) await refreshDevices();
  } catch (error) {
    if (id !== requestId) return;
    pending = false;
    setSource('idle');
    showFeedback(audioError(error));
    void refreshDevices();
  }
}

function stopMicrophone() {
  requestId++;
  pending = false;
  audio.stop();
  showFeedback();
  setSource('idle');
}

microphoneButton.addEventListener('click', () => {
  if (source === 'mic' || pending) stopMicrophone();
  else void startMicrophone();
});
demoButton.addEventListener('click', () => {
  if (source === 'demo') {
    setSource('idle');
    return;
  }
  stopMicrophone();
  demoStart = performance.now() / 1000;
  setSource('demo');
});
audioInput.addEventListener('change', () => {
  showFeedback();
  if (source === 'mic' || pending) void startMicrophone();
});
navigator.mediaDevices?.addEventListener('devicechange', refreshDevices);
window.addEventListener('pagehide', stopMicrophone);
void refreshDevices();

document.querySelector('.mode-group').addEventListener('change', (event) => {
  mode = event.target.value;
  byId('mode-tag').textContent = modes[mode];
  lastRender = -Infinity;
});

const stageClose = document.createElement('button');
stageClose.type = 'button';
stageClose.className = 'button stage-close';
stageClose.textContent = 'Свернуть';
stageClose.hidden = true;
stage.append(stageClose);
const stageBackground = document.querySelectorAll(
  '.topbar, .intro, .controls, .preview-heading, .telemetry, .footer',
);

function updateExpanded() {
  const expanded = document.fullscreenElement === stage || stage.classList.contains('is-expanded');
  stageBackground.forEach((element) => { element.inert = expanded; });
  if (expanded) {
    stage.setAttribute('role', 'dialog');
    stage.setAttribute('aria-modal', 'true');
    stage.setAttribute('aria-labelledby', 'mode-tag');
  } else {
    stage.removeAttribute('role');
    stage.removeAttribute('aria-modal');
    stage.removeAttribute('aria-labelledby');
  }
  stageClose.hidden = !expanded;
  expandButton.title = expanded ? 'Свернуть просмотр' : 'На весь экран';
  expandButton.setAttribute('aria-label', expandButton.title);
  expandButton.querySelector('use').setAttribute('href', expanded ? '#icon-collapse' : '#icon-expand');
  if (expanded) stageClose.focus();
  else expandButton.focus();
  resize();
}

function closeStage() {
  if (document.fullscreenElement === stage) void document.exitFullscreen();
  if (stage.classList.contains('is-expanded')) {
    stage.classList.remove('is-expanded');
    updateExpanded();
  }
}

expandButton.addEventListener('click', async () => {
  if (document.fullscreenElement === stage || stage.classList.contains('is-expanded')) {
    closeStage();
    return;
  }
  try {
    await stage.requestFullscreen();
  } catch {
    stage.classList.add('is-expanded');
    updateExpanded();
  }
});
stageClose.addEventListener('click', closeStage);
document.addEventListener('fullscreenchange', updateExpanded);
document.addEventListener('keydown', (event) => {
  if (!stage.classList.contains('is-expanded')) return;
  if (event.key === 'Escape') closeStage();
  if (event.key === 'Tab') {
    event.preventDefault();
    stageClose.focus();
  }
});

function sampleDemo(time) {
  const phase = time - demoStart;
  const beat = 0.24 + 0.54 * Math.pow((1 + Math.cos(phase * 11)) / 2, 4);
  const tones = [
    [170 + 30 * Math.sin(phase * 1.8), beat * .46],
    [390 + 60 * Math.cos(phase * 1.6), .16],
    [960 + 160 * Math.sin(phase * 1.2), .105],
    [2400 + 310 * Math.cos(phase * .7), .065],
    [4900 + 810 * Math.sin(phase * .82), .034],
  ];
  const { frequency, waveform, sampleRate } = demoFrame;
  frequency.fill(0);
  waveform.fill(0);
  for (const [hertz, amplitude] of tones) {
    const bin = hertz * waveform.length / sampleRate;
    const bandwidth = 1.2 + bin / 27;
    for (let i = Math.max(0, Math.floor(bin - 6 * bandwidth)); i <= Math.min(frequency.length - 1, bin + 6 * bandwidth); i++) {
      const weight = Math.exp(-Math.abs(i - bin) / bandwidth);
      frequency[i] = Math.max(frequency[i], Math.round(weight * Math.min(255, amplitude * 1400)));
    }
    const step = hertz * 2 * Math.PI / sampleRate;
    for (let i = 0; i < waveform.length; i++) {
      waveform[i] += amplitude * Math.sin(i * step + phase * (6 + step));
    }
  }
  const squared = waveform.reduce((sum, value) => sum + value * value, 0);
  demoFrame.rms = Math.sqrt(squared / waveform.length);
  demoFrame.dbfs = 20 * Math.log10(demoFrame.rms);
  demoFrame.level = Math.min(1, demoFrame.rms * 3);
  return demoFrame;
}

function writeMetric(id, value) {
  const metric = byId(id);
  metric.firstChild.nodeValue = `${value} `;
  metric.value = value;
}

function updateMetrics(frame) {
  const db = frame.active && frame.rms > 0 ? frame.dbfs : -Infinity;
  const dbText = Number.isFinite(db) ? number.format(db) : '−∞';
  byId('input-db').textContent = `${dbText} dBFS`;
  const boundedDb = Math.max(-90, Math.min(0, db));
  levelMeter.setAttribute('aria-valuenow', String(Math.round(boundedDb)));
  levelMeter.setAttribute('aria-valuetext', `${dbText} децибел полной шкалы`);
  const on = Math.ceil(Math.max(0, (boundedDb + 60) / 60) * meterSegments.length);
  meterSegments.forEach((segment, index) => segment.classList.toggle('on', index < on));

  let peak = 0;
  let peakMagnitude = frame.spectrumDecibels ? -92 : 0;
  const spectrum = frame.spectrumDecibels ?? frame.frequency;
  if (frame.active) {
    for (let i = 1; i < spectrum.length; i++) {
      if (spectrum[i] > peakMagnitude) {
        peak = i;
        peakMagnitude = spectrum[i];
      }
    }
  }
  writeMetric('rms-value', frame.active ? dbText : '—');
  writeMetric('peak-value', peak ? number.format(Math.round(peak * frame.sampleRate / (2 * frame.frequency.length))) : '—');
  writeMetric('rate-value', frame.active ? number.format(frame.sampleRate / 1000) : '—');
}

function render(milliseconds) {
  requestAnimationFrame(render);
  if (reducedMotion.matches && milliseconds - lastRender < (source === 'idle' ? 200 : 33)) return;
  lastRender = milliseconds;
  const time = milliseconds / 1000;
  const frame = source === 'demo' ? sampleDemo(time) : audio.sample();
  visualizer.draw(mode, frame, time);
  if (milliseconds - lastReadout >= 100) {
    updateMetrics(frame);
    lastReadout = milliseconds;
  }
}

function resize() {
  visualizer.resize();
  lastRender = -Infinity;
}

new ResizeObserver(resize).observe(stage);
window.addEventListener('resize', resize);
resize();
renderSource();
requestAnimationFrame(render);
