// Lumetri-scope numbers from rendered frames: exposure (luma percentiles), colour balance, white balance on
// near-neutral pixels, saturation, clipping, and what changes would match a reference.
import type { Pixels } from "./png.ts";

/** Part of the frame, normalised: [x, y, width, height] with 0,0 top left. */
export type Region = [number, number, number, number];

export interface Scope {
  /** Rec. 709 luma of the display values, 0-1. */
  luma: { p5: number; p50: number; p95: number; mean: number };
  /** Mean of each channel, 0-1. */
  rgb: [number, number, number];
  /** Mean HSV saturation, 0-1. */
  saturation: number;
  /** Near-neutral pixels (greys, whites, clouds): their red and blue relative to green. 1,1 = neutral. */
  neutral?: { r: number; b: number; share: number };
  /** Share of pixels with a channel at 254-255 / luma under 2%. */
  clipped: number;
  crushed: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function measure(frames: Pixels[], region?: Region): Scope {
  const hist = new Uint32Array(256);
  let n = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let ss = 0;
  let sy = 0;
  let clipped = 0;
  let crushed = 0;
  let nn = 0;
  let nr = 0;
  let ng = 0;
  let nb = 0;
  for (const f of frames) {
    const [rx, ry, rw, rh] = region ?? [0, 0, 1, 1];
    const x0 = Math.floor(rx * f.width);
    const y0 = Math.floor(ry * f.height);
    const x1 = Math.min(f.width, Math.ceil((rx + rw) * f.width));
    const y1 = Math.min(f.height, Math.ceil((ry + rh) * f.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * f.width + x) * 3;
        const r = f.rgb[o];
        const g = f.rgb[o + 1];
        const b = f.rgb[o + 2];
        const yv = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        hist[Math.min(255, Math.round(yv))]++;
        n++;
        sr += r;
        sg += g;
        sb += b;
        sy += yv;
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = mx ? (mx - mn) / mx : 0;
        ss += sat;
        if (mx >= 254) clipped++;
        if (yv < 5) crushed++;
        // Neutral: little saturation, not black, not blown out.
        if (sat < 0.15 && yv > 50 && mx < 250) {
          nn++;
          nr += r;
          ng += g;
          nb += b;
        }
      }
    }
  }
  if (!n) return { luma: { p5: 0, p50: 0, p95: 0, mean: 0 }, rgb: [0, 0, 0], saturation: 0, clipped: 0, crushed: 0 };
  const pct = (p: number) => {
    let acc = 0;
    for (let i = 0; i < 256; i++) if ((acc += hist[i]) >= p * n) return r3(i / 255);
    return 1;
  };
  const out: Scope = {
    luma: { p5: pct(0.05), p50: pct(0.5), p95: pct(0.95), mean: r3(sy / n / 255) },
    rgb: [r3(sr / n / 255), r3(sg / n / 255), r3(sb / n / 255)],
    saturation: r3(ss / n),
    clipped: r3(clipped / n),
    crushed: r3(crushed / n),
  };
  // Under 1% of the frame is too little to judge white balance by.
  if (nn / n >= 0.01 && ng > 0) out.neutral = { r: r3(nr / ng), b: r3(nb / ng), share: r3(nn / n) };
  return out;
}

/** sRGB display value to linear light. */
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export interface Match {
  /** Stops to add so the midtones match (Lumetri Exposure is in stops). */
  exposure: number;
  /** Change of the 5th / 95th luma percentile wanted (negative: lower). */
  shadows: number;
  highlights: number;
  /** Reference saturation / this one: 1.2 = 20% more saturation wanted. */
  saturation: number;
  /** Neutral red / blue to reach (both shots need near-neutral pixels): r up and b down is warmer. */
  white_balance?: { r: number; b: number; warmer: boolean };
}

/** What would bring `s` to the reference `ref`. */
export function toMatch(s: Scope, ref: Scope): Match {
  const mid = (v: number) => Math.max(linear(Math.max(v, 0.01)), 1e-4);
  const m: Match = {
    exposure: Math.round(Math.log2(mid(ref.luma.p50) / mid(s.luma.p50)) * 100) / 100,
    shadows: r3(ref.luma.p5 - s.luma.p5),
    highlights: r3(ref.luma.p95 - s.luma.p95),
    saturation: s.saturation ? Math.round((ref.saturation / s.saturation) * 100) / 100 : 1,
  };
  if (s.neutral && ref.neutral) {
    m.white_balance = { r: r3(ref.neutral.r - s.neutral.r), b: r3(ref.neutral.b - s.neutral.b), warmer: ref.neutral.r / ref.neutral.b > s.neutral.r / s.neutral.b };
  }
  return m;
}
