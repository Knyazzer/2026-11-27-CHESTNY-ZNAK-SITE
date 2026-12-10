const TAU = Math.PI * 2;
const RAY_COUNT = 72;
const CONTOUR_POINTS = 112;
const TWO_PI_PHASE = 0.618033988749895 * TAU;

const EMPTY_FREQUENCIES = new Uint8Array();
const EMPTY_WAVEFORM = new Float32Array();

export function createVisualizer(canvas) {
  const context = canvas.getContext("2d", { alpha: false });
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  let width = 0;
  let height = 0;
  let backdrop;
  let previousTime;
  let previousMode;
  let energy = 0;
  let peaks = new Float32Array();
  let bars = new Float32Array();

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(bounds.width * ratio));
    const pixelHeight = Math.max(1, Math.round(bounds.height * ratio));

    width = Math.max(1, bounds.width);
    height = Math.max(1, bounds.height);
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);

    backdrop = context.createRadialGradient(
      width * 0.5, height * 0.46, 0,
      width * 0.5, height * 0.46, Math.max(width, height) * 0.7,
    );
    backdrop.addColorStop(0, "#0b1325");
    backdrop.addColorStop(0.52, "#080d19");
    backdrop.addColorStop(1, "#060911");
  }

  function draw(mode, frame, time) {
    if (!backdrop) resize();

    const elapsed = previousTime === undefined ? 1 / 60 : Math.max(0, Math.min(time - previousTime, 0.1));
    const active = frame?.active === true;
    const frequency = active ? frame.frequency ?? EMPTY_FREQUENCIES : EMPTY_FREQUENCIES;
    const level = active ? Math.min(1, Math.max(0, frame.level || 0)) : 0;
    const reaction = 1 - Math.exp(-elapsed / (level > energy ? 0.045 : 0.2));

    energy += (level - energy) * reaction;
    previousTime = time;
    if (previousMode !== mode) {
      bars.fill(0);
      peaks.fill(0);
      previousMode = mode;
    }

    context.fillStyle = backdrop;
    context.fillRect(0, 0, width, height);

    if (mode === "orb") {
      const motionTime = reducedMotion.matches ? 0 : time;
      const visibleEnergy = reducedMotion.matches ? energy * 0.48 : energy;
      drawOrb(context, width, height, frequency, frame?.sampleRate, visibleEnergy, motionTime);
    }

    if (mode === "spectrum") {
      const bounds = graphBounds(width, height);
      const count = Math.max(16, Math.min(64, Math.floor(bounds.width / 11)));
      if (bars.length !== count) {
        bars = new Float32Array(count);
        peaks = new Float32Array(count);
      }

      drawGrid(context, bounds);
      drawSpectrum(context, bounds, frequency, frame?.sampleRate, elapsed, bars, peaks);
    }

    if (mode === "wave") {
      const bounds = graphBounds(width, height);
      const waveform = active ? frame.waveform ?? EMPTY_WAVEFORM : EMPTY_WAVEFORM;
      drawGrid(context, bounds);
      drawWave(context, bounds, waveform);
      if (waveform.length && frame.sampleRate) {
        const span = (waveform.length - 1) * 1000 / frame.sampleRate;
        const milliseconds = (value) => `${value.toFixed(1).replace(".", ",")} мс`;
        drawAxis(context, bounds, [[0, "0 мс"], [0.5, milliseconds(span * 0.5)], [1, milliseconds(span)]]);
      }
    }
  }

  return { draw, resize };
}

function amplitudeBetween(frequency, sampleRate, lower, upper) {
  if (!frequency.length || !sampleRate) return 0;

  const binsPerHertz = frequency.length * 2 / sampleRate;
  const start = Math.max(1, Math.floor(lower * binsPerHertz));
  const end = Math.min(frequency.length, Math.max(start + 1, Math.ceil(upper * binsPerHertz)));
  let sum = 0;
  let peak = 0;
  for (let bin = start; bin < end; bin += 1) {
    const magnitude = frequency[bin] / 255;
    sum += magnitude * magnitude;
    peak = Math.max(peak, magnitude);
  }

  return end > start ? peak * 0.55 + Math.sqrt(sum / (end - start)) * 0.45 : 0;
}

function orbRadius(angle, time, size, bass, mid) {
  return size * (
    1
    + 0.076 * Math.sin(angle * 2 + time * 0.44)
    + (0.054 + 0.048 * bass) * Math.sin(angle * 3 - time * 0.69 + 1.16)
    + (0.036 + 0.032 * mid) * Math.cos(angle * 5 + time * 0.95 - 0.7)
    + 0.018 * Math.sin(angle * 8 - time * 0.72)
  );
}

function paintGlow(context, x, y, radius, color, strength) {
  const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, `rgba(${color}, ${strength})`);
  gradient.addColorStop(0.42, `rgba(${color}, ${strength * 0.36})`);
  gradient.addColorStop(1, `rgba(${color}, 0)`);
  context.fillStyle = gradient;
  context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function drawOrb(context, width, height, frequency, sampleRate, energy, time) {
  const x = width * 0.5;
  const y = height * 0.49;
  const bass = amplitudeBetween(frequency, sampleRate, 40, 240);
  const mid = amplitudeBetween(frequency, sampleRate, 240, 2600);
  const treble = amplitudeBetween(frequency, sampleRate, 2600, 11000);
  const size = Math.min(width, height) * (0.226 + 0.031 * energy + 0.02 * bass);
  const tilt = time * 0.15;

  context.save();
  context.translate(x, y);

  paintGlow(context, -size * 0.42, size * 0.08, size * 2.45, "12, 72, 131", 0.25);
  paintGlow(context, size * 0.62, -size * 0.2, size * 2.2, "50, 37, 143", 0.29);

  context.globalCompositeOperation = "screen";
  drawRays(context, size, bass, mid, treble, energy, time);

  paintGlow(context, -size * 0.39, size * 0.28, size * 1.56, "0, 132, 168", 0.23 + energy * 0.08);
  paintGlow(context, size * 0.66, -size * 0.28, size * 1.5, "56, 61, 221", 0.25 + energy * 0.12);

  // Soft wide contours sit behind the sharper filaments.
  const color = context.createLinearGradient(-size, size * 0.76, size, -size * 0.72);
  color.addColorStop(0, "#29f0dd");
  color.addColorStop(0.33, "#337fb3");
  color.addColorStop(0.61, "#4058dc");
  color.addColorStop(0.83, "#8b78ff");
  color.addColorStop(1, "#63bfff");
  context.strokeStyle = color;

  for (let contour = 0; contour < 10; contour += 1) {
    const spread = contour / 9;
    context.lineWidth = size * (0.11 - spread * 0.08);
    context.globalAlpha = 0.055 + spread * 0.035 + energy * 0.008;
    traceContour(context, size, bass, mid, time, 0.9 + spread * 0.21, 0.24 * contour, tilt);
    context.stroke();
  }

  context.globalAlpha = 1;
  context.save();
  traceContour(context, size, bass, mid, time, 1, 0, tilt);
  context.clip();
  paintGlow(context, -size * 0.78, size * 0.46, size * 1.72, "5, 194, 198", 0.55 + bass * 0.16);
  paintGlow(context, size * 0.84, -size * 0.67, size * 1.63, "103, 91, 246", 0.53 + mid * 0.19);
  paintGlow(context, -size * 0.43, -size * 0.83, size * 1.16, "40, 147, 226", 0.47);
  paintGlow(context, size * 0.07, size * 1.05, size * 1.16, "43, 82, 244", 0.44);
  drawCurrents(context, size, time, mid);
  context.restore();

  for (let thread = 0; thread < 15; thread += 1) {
    const spread = thread / 14;
    context.lineWidth = thread === 7 ? 1.25 : 0.65;
    context.globalAlpha = 0.09 + Math.sin(spread * Math.PI) * (0.24 + energy * 0.17);
    traceContour(context, size, bass, mid, time, 0.87 + spread * 0.28, thread * 0.22, tilt);
    context.stroke();
  }

  context.globalAlpha = 1;
  drawParticles(context, size, treble, time);
  context.restore();
}

function traceContour(context, size, bass, mid, time, scale, phase, tilt) {
  context.beginPath();
  for (let point = 0; point <= CONTOUR_POINTS; point += 1) {
    const angle = point / CONTOUR_POINTS * TAU;
    const radius = orbRadius(angle, time, size, bass, mid) * scale
      + size * (0.015 * Math.sin(9 * angle + phase + time * 0.88)
      + 0.022 * Math.cos(4 * angle - phase + time * 0.54));
    const x = Math.cos(angle + tilt) * radius;
    const y = Math.sin(angle + tilt) * radius * 0.96;
    if (point === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.closePath();
}

function drawRays(context, size, bass, mid, treble, energy, time) {
  const rotation = time * 0.15;
  const glow = context.createRadialGradient(0, 0, size * 0.69, 0, 0, size * 2.72);
  glow.addColorStop(0, "#464d9e00");
  glow.addColorStop(0.2, "#4596d47f");
  glow.addColorStop(0.48, "#687cdf41");
  glow.addColorStop(1, "#626cdf00");

  context.strokeStyle = glow;
  context.lineCap = "round";

  for (let ray = 0; ray < RAY_COUNT; ray += 1) {
    const angle = ray / RAY_COUNT * TAU;
    const direction = angle + rotation;
    const phase = ray * TWO_PI_PHASE;
    const ribbon = Math.pow(0.5 + 0.5 * Math.sin(angle * 5 + time * 0.36), 3);
    const intensity = 0.7 + 0.3 * Math.sin(phase + time * 0.68);
    const inner = orbRadius(angle, time, size, bass, mid) * 0.78;
    const length = size * (0.15 + ribbon * 0.98 + (0.42 * energy + 0.38 * bass) * intensity);
    const outer = inner + length;
    const curl = 0.12 + 0.18 * Math.sin(angle * 3 + time * 0.58);

    context.beginPath();
    context.moveTo(Math.cos(direction - curl) * inner, Math.sin(direction - curl) * inner * 0.96);
    context.bezierCurveTo(
      Math.cos(direction) * (inner + length * 0.34), Math.sin(direction) * (inner + length * 0.34),
      Math.cos(direction + curl * 0.8) * (inner + length * 0.69), Math.sin(direction + curl * 0.8) * (inner + length * 0.69),
      Math.cos(direction + curl * 0.4) * outer, Math.sin(direction + curl * 0.4) * outer,
    );
    context.globalAlpha = (0.18 + ribbon * 0.49 + treble * 0.13) * intensity;
    context.lineWidth = 0.75 + ribbon * 1.2 + bass * 1.45;
    context.stroke();
  }
  context.globalAlpha = 1;
}

function drawCurrents(context, size, time, mid) {
  const flare = context.createLinearGradient(-size, -size * 0.63, size * 0.77, size * 0.68);
  flare.addColorStop(0, "#493ac200");
  flare.addColorStop(0.22, "#6279c6a6");
  flare.addColorStop(0.52, "#56c6ed11");
  flare.addColorStop(0.76, "#4cebd794");
  flare.addColorStop(1, "#493ac200");

  context.rotate(-0.56 + 0.11 * Math.sin(time * 0.39));
  context.strokeStyle = flare;
  context.lineWidth = 0.7 + mid * 0.65;
  for (let line = 0; line < 28; line += 1) {
    const spread = line / 27;
    const pathY = size * (spread * 2.1 - 1.04);
    const drift = Math.sin(time * 0.47 + spread * 5.2);
    context.globalAlpha = 0.31 + Math.pow(Math.sin(spread * 11.6 + 0.6), 2) * 0.32;
    context.beginPath();
    context.moveTo(-size * 1.33, pathY - size * 0.33);
    context.bezierCurveTo(
      -size * 0.55, pathY - size * (0.73 + drift * 0.22),
      size * 0.26, pathY + size * (0.58 - drift * 0.25),
      size * 1.28, pathY + size * 0.12,
    );
    context.stroke();
  }
}

function drawParticles(context, size, treble, time) {
  for (let particle = 0; particle < 84; particle += 1) {
    const angle = particle * TWO_PI_PHASE + time * (0.027 + (particle % 4) * 0.006);
    const spread = ((particle * 29) % 83) / 82;
    const radius = size * (0.97 + spread * spread * 1.72);
    const flicker = 0.58 + 0.42 * Math.sin(particle * 5.13 + time * 0.72);
    const opacity = (1 - spread * 0.64) * (0.1 + 0.24 * flicker + 0.19 * treble);
    const dot = particle % 13 === 0 ? 1.13 : 0.57;

    context.fillStyle = particle % 3 === 0 ? "#86d9f9" : "#9799ee";
    context.globalAlpha = opacity;
    context.beginPath();
    context.arc(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.82, dot, 0, TAU);
    context.fill();
  }
  context.globalAlpha = 1;
}

function graphBounds(width, height) {
  return {
    x: width * 0.087,
    y: height * 0.19,
    width: width * 0.826,
    height: height * 0.6,
  };
}

function drawGrid(context, bounds) {
  const columns = 12;
  const rows = 8;
  const bottom = bounds.y + bounds.height;
  const right = bounds.x + bounds.width;
  context.save();
  context.strokeStyle = "#7791c923";
  context.lineWidth = 1;

  context.beginPath();
  for (let column = 0; column <= columns; column += 1) {
    const x = bounds.x + bounds.width * column / columns;
    context.moveTo(x, bounds.y);
    context.lineTo(x, bottom);
  }
  for (let row = 0; row <= rows; row += 1) {
    const y = bounds.y + bounds.height * row / rows;
    context.moveTo(bounds.x, y);
    context.lineTo(right, y);
  }
  context.stroke();
  context.restore();
}

function drawAxis(context, bounds, ticks) {
  context.save();
  context.fillStyle = "#a8adc6";
  context.font = "12px Consolas, monospace";
  context.textBaseline = "top";
  for (const [position, label] of ticks) {
    context.textAlign = position === 0 ? "left" : position === 1 ? "right" : "center";
    context.fillText(label, bounds.x + position * bounds.width, bounds.y + bounds.height + 8);
  }
  context.restore();
}

function drawSpectrum(context, bounds, frequency, sampleRate, elapsed, bars, peaks) {
  const bottom = bounds.y + bounds.height;
  const step = bounds.width / bars.length;
  const barWidth = step * 0.62;
  const minFrequency = 45;
  const maxFrequency = Math.min(16000, (sampleRate || 48000) / 2);
  const frequencyRatio = maxFrequency / minFrequency;
  const fill = context.createLinearGradient(0, bottom, 0, bounds.y);
  fill.addColorStop(0, "#284d9c");
  fill.addColorStop(0.48, "#427bea");
  fill.addColorStop(1, "#73f3ee");

  context.save();
  for (let band = 0; band < bars.length; band += 1) {
    const x = bounds.x + band * step + (step - barWidth) * 0.5;
    const lower = minFrequency * frequencyRatio ** (band / bars.length);
    const upper = minFrequency * frequencyRatio ** ((band + 1) / bars.length);
    const magnitude = amplitudeBetween(frequency, sampleRate, lower, upper);
    const response = 1 - Math.exp(-elapsed / (magnitude > bars[band] ? 0.046 : 0.19));
    bars[band] += (magnitude - bars[band]) * response;
    peaks[band] = Math.max(bars[band], peaks[band] - elapsed * 0.45);

    const barHeight = bars[band] * bounds.height;
    context.fillStyle = barHeight > 2 ? fill : "#76a6fa42";
    context.fillRect(x, bottom - Math.max(2, barHeight), barWidth, Math.max(2, barHeight));

    if (peaks[band] > 0.025) {
      context.fillStyle = "#9ceafa";
      context.fillRect(x, bottom - peaks[band] * bounds.height - 2, barWidth, 1.2);
    }
  }
  context.restore();

  const frequencies = bounds.width < 410 ? [250, 1000] : [100, 250, 1000, 4000, 8000];
  const formatFrequency = (hertz) => hertz < 1000
    ? `${hertz} Гц`
    : `${Number((hertz / 1000).toFixed(1)).toString().replace(".", ",")} кГц`;
  const ticks = [[0, formatFrequency(minFrequency)]];
  for (const hz of frequencies) {
    if (hz >= maxFrequency * 0.7) break;
    ticks.push([Math.log(hz / minFrequency) / Math.log(frequencyRatio), formatFrequency(hz)]);
  }
  ticks.push([1, formatFrequency(maxFrequency)]);
  drawAxis(context, bounds, ticks);
}

function drawWave(context, bounds, waveform) {
  const centerY = bounds.y + bounds.height * 0.5;
  const pointCount = Math.min(waveform.length, Math.max(2, Math.floor(bounds.width * 1.5)));
  const traceColor = context.createLinearGradient(bounds.x, 0, bounds.x + bounds.width, 0);
  traceColor.addColorStop(0, "#427fe4");
  traceColor.addColorStop(0.5, "#63edeb");
  traceColor.addColorStop(1, "#9a85f8");

  context.save();
  context.beginPath();
  if (pointCount >= 2) {
    for (let point = 0; point < pointCount; point += 1) {
      const fraction = point / (pointCount - 1);
      const value = waveform[Math.round(fraction * (waveform.length - 1))];
      const x = bounds.x + fraction * bounds.width;
      const y = centerY - value * bounds.height * 0.5;
      if (point === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
  } else {
    context.moveTo(bounds.x, centerY);
    context.lineTo(bounds.x + bounds.width, centerY);
  }

  context.lineJoin = "round";
  context.lineCap = "round";
  context.strokeStyle = traceColor;
  context.lineWidth = 6;
  context.globalAlpha = 0.13;
  context.stroke();
  context.lineWidth = 1.65;
  context.globalAlpha = pointCount >= 2 ? 0.96 : 0.42;
  context.stroke();
  context.restore();
}
