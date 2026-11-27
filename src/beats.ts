// Beats in music, for beat_markers: ffmpeg decodes the audio (mono, 11025 Hz), a spectral-flux onset envelope shows
// where notes and hits start, its autocorrelation gives the tempo, and the phase that lines a beat grid up with the
// strongest onsets places the beats; each beat then moves to the onset peak next to it. Pure apart from decode.
import { spawn } from "node:child_process";
import { ToolError } from "./errors.ts";

export const RATE = 11025;
const WIN = 1024;
const HOP = 256;

/** Mono float samples of part of a media file, via ffmpeg (on PATH or PRE_MOTION_FFMPEG). */
export function decode(path: string, from: number, duration: number, ffmpeg = process.env.PRE_MOTION_FFMPEG || "ffmpeg", signal?: AbortSignal): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", "-ss", String(Math.max(0, from)), "-t", String(duration), "-i", path, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"];
    const p = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], signal });
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "ENOENT" ? new ToolError("UNSUPPORTED", "beat detection needs ffmpeg, which was not found.", "Install it (brew install ffmpeg), or set PRE_MOTION_FFMPEG to its path.") : e),
    );
    p.on("close", (code) => {
      if (code !== 0) return reject(new ToolError("PR_ERROR", `ffmpeg could not read ${path}: ${err.trim().slice(0, 300)}`));
      const b = Buffer.concat(chunks);
      resolve(new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)).slice());
    });
  });
}

/** In-place radix-2 FFT of re / im (length a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k + len / 2] = re[i + k] - ar;
        im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar;
        im[i + k] += ai;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Log-spaced bands over the spectrum (bin ranges), from about 40 Hz up. */
function bands(n: number, rate: number): Array<[number, number]> {
  const edges = [40, 120, 250, 500, 1000, 2000, 4000, rate / 2].map((f) => Math.max(1, Math.min(n, Math.round((f / rate) * 2 * n))));
  return edges.slice(0, -1).map((e, i) => [e, Math.max(e + 1, edges[i + 1])] as [number, number]);
}

/**
 * Spectral flux: how much each band's (log) spectrum grows from one hop to the next. Each band is normalised to
 * its own average, so a kick (a few low bins) counts as much as a hi-hat (hundreds of high ones); the lowest bands
 * count double, since the beat usually sits in the kick and bass. One value per hop.
 */
export function onsetEnvelope(samples: Float32Array, rate = RATE): { env: Float64Array; fps: number } {
  const frames = Math.max(0, Math.floor((samples.length - WIN) / HOP) + 1);
  const bs = bands(WIN / 2, rate);
  const flux = bs.map(() => new Float64Array(frames));
  const hann = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN));
  let prev = new Float64Array(WIN / 2);
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < WIN; i++) {
      re[i] = samples[f * HOP + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float64Array(WIN / 2);
    for (let k = 1; k < WIN / 2; k++) mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
    if (f > 0) {
      bs.forEach(([a, b], j) => {
        let sum = 0;
        for (let k = a; k < b; k++) sum += Math.max(0, mag[k] - prev[k]);
        flux[j][f] = sum / (b - a);
      });
    }
    prev = mag;
  }
  const env = new Float64Array(frames);
  bs.forEach((_, j) => {
    const mean = flux[j].reduce((x, y) => x + y, 0) / (frames || 1) || 1;
    const weight = j < 2 ? 2 : 1;
    for (let f = 0; f < frames; f++) env[f] += (weight * flux[j][f]) / mean;
  });
  // remove the slow trend so loud passages don't count as onsets
  const out = new Float64Array(frames);
  const w = Math.round(rate / HOP / 2);
  let sum = 0;
  for (let i = 0; i < frames; i++) {
    sum += env[i] - (i - 2 * w - 1 >= 0 ? env[i - 2 * w - 1] : 0);
    const n = Math.min(i + 1, 2 * w + 1);
    out[i] = Math.max(0, env[i] - sum / n);
  }
  return { env: out, fps: rate / HOP };
}

/** Beats per minute from the envelope's autocorrelation, favouring 80-160 BPM (where most music is felt). */
export function tempo(env: Float64Array, fps: number, min = 60, max = 190): number {
  const lo = Math.floor((60 * fps) / max);
  const hi = Math.ceil((60 * fps) / min);
  const mean = env.reduce((a, b) => a + b, 0) / (env.length || 1);
  const x = env.map((v) => v - mean);
  const ac = (lag: number) => {
    let s = 0;
    for (let i = lag; i < x.length; i++) s += x[i] * x[i - lag];
    return s / (x.length - lag);
  };
  const scores: number[] = [];
  let best = lo;
  for (let lag = lo; lag <= hi && lag < x.length / 2; lag++) {
    const bpm = (60 * fps) / lag;
    // a periodic envelope correlates as well at every multiple of its beat: a broad preference around 120 BPM picks
    // the beat itself, not half or double
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.8) ** 2);
    const s = Math.max(0, ac(lag)) * prior;
    scores[lag] = s;
    if (s > (scores[best] ?? -Infinity)) best = lag;
  }
  // parabolic refinement between lags
  const a = scores[best - 1];
  const b = scores[best];
  const c = scores[best + 1];
  const shift = a !== undefined && c !== undefined && a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  return (60 * fps) / (best + Math.max(-0.5, Math.min(0.5, shift)));
}

/** Beat times (s from the start of the samples): the grid of the tempo through the strongest onsets. */
export function beatTimes(env: Float64Array, fps: number, bpm: number): number[] {
  const period = (60 * fps) / bpm;
  let bestPhase = 0;
  let bestScore = -Infinity;
  for (let ph = 0; ph < period; ph += 0.25) {
    let s = 0;
    for (let t = ph; t < env.length; t += period) s += env[Math.round(t)] ?? 0;
    if (s > bestScore) {
      bestScore = s;
      bestPhase = ph;
    }
  }
  // From the best phase, beat to beat: each beat one period after the last, moved to the onset peak beside it when
  // there is a clear one, so a tempo a little off doesn't drift away from the music.
  const mean = env.reduce((a, b) => a + b, 0) / (env.length || 1);
  const reach = Math.max(1, Math.round(period * 0.12));
  const out: number[] = [];
  for (let t = bestPhase; t < env.length; ) {
    const c = Math.round(t);
    let at = c;
    for (let i = Math.max(0, c - reach); i <= Math.min(env.length - 1, c + reach); i++) if (env[i] > env[at]) at = i;
    const beat = env[at] > 1.5 * mean ? at : t;
    // the flux peaks about a frame after the window's centre reaches the onset (measured on synthetic hits)
    out.push((beat + WIN / HOP / 2 + 1) / fps);
    t = beat + period;
  }
  return out;
}

/** Tempo and beats of the samples. */
export function analyse(samples: Float32Array, rate = RATE): { bpm: number; beats: number[] } {
  const { env, fps } = onsetEnvelope(samples, rate);
  if (env.length < fps * 3) throw new ToolError("BAD_ARGS", "Too little audio to find a beat (needs about 3 s or more).");
  const bpm = tempo(env, fps);
  return { bpm: Math.round(bpm * 10) / 10, beats: beatTimes(env, fps, bpm) };
}
