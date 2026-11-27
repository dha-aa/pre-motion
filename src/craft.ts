// The editing crafts behind the Phase 2 tools (src/tools/craft.ts), as pure functions: which ranges of a take to
// keep, the Volume keyframes that duck music under speech, the keyframes of a camera move or fade, the Scale and
// Position that reframe a shot, and shot lengths that land on beats. test/craft.test.ts checks them.

export interface Word {
  text: string;
  /** Source seconds. */
  start: number;
  end: number;
  /** Timeline seconds, when transcribe was given a clip. */
  timeline?: [number, number];
}

export type Span = [number, number];
export interface Key {
  time: number;
  value: number | [number, number];
  ease?: "linear" | "bezier" | "hold";
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;
export const snap = (x: number, fps: number) => Math.round(x * fps) / fps;

/** Filler sounds, as Premiere's Speech to Text writes them ("um", "Uh,", "hmm"). */
export const FILLER = /^(u+m+|u+h+m*|e+r+m+|a+h+|h+m+|m+h*m+|e+h+)[,.!?…]*$/i;

/** Merged spans; spans closer than gap become one. */
export function mergeSpans(spans: Span[], gap = 0): Span[] {
  const s = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a - last[1] <= gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export interface KeepOptions {
  /** The take's source in and out: nothing outside is kept. */
  from: number;
  to: number;
  /** Seconds of room kept before and after the words. */
  pad?: number;
  /** A silence between words at least this long is cut. */
  minPause?: number;
  /** Cut filler sounds (um, uh) too. */
  fillers?: boolean;
  /** Frame rate to snap the cut points to. */
  fps?: number;
}

/**
 * The source ranges of a take to keep: every word with pad around it, pauses of minPause or more cut out, filler
 * sounds cut (each is a cut, even mid-sentence). Widened to whole frames; pieces under 2 frames are dropped.
 */
export function keepRanges(words: Word[], o: KeepOptions): Span[] {
  const pad = o.pad ?? 0.12;
  const minPause = o.minPause ?? 0.5;
  const fps = o.fps ?? 30;
  const ranges: Span[] = [];
  let prevEnd = -Infinity;
  let skipped = false;
  for (const w of [...words].sort((a, b) => a.start - b.start)) {
    if (w.end <= o.from || w.start >= o.to) continue;
    if (o.fillers !== false && FILLER.test(w.text.trim())) {
      skipped = true;
      continue;
    }
    const a = Math.max(o.from, w.start - pad);
    const b = Math.min(o.to, w.end + pad);
    const last = ranges[ranges.length - 1];
    if (last && !skipped && w.start - prevEnd < minPause) last[1] = Math.max(last[1], b);
    else if (last && a <= last[1]) last[1] = Math.max(last[1], b); // padding meets: no room for a cut
    else ranges.push([a, b]);
    prevEnd = w.end;
    skipped = false;
  }
  // outward to frames (never into a word's padding), but inside the take
  const lo = Math.ceil(o.from * fps - 1e-6) / fps;
  const hi = Math.floor(o.to * fps + 1e-6) / fps;
  const out = (a: number, b: number): Span => [Math.max(lo, Math.floor(a * fps + 1e-6) / fps), Math.min(hi, Math.ceil(b * fps - 1e-6) / fps)];
  return mergeSpans(ranges.map(([a, b]) => out(a, b))).filter(([a, b]) => b - a >= 2 / fps - 1e-9);
}

export interface DuckOptions {
  /** The music's level in dB away from speech (0 = as recorded). */
  level: number;
  /** dB under speech, relative to level (negative). */
  amount: number;
  /** Seconds the dip starts before speech, and the level takes to come back after it. */
  attack?: number;
  release?: number;
  /** Speech spans closer than this stay ducked between them (no pumping). */
  mergeGap?: number;
  fadeIn?: number;
  fadeOut?: number;
}

/** Below this the music is silent (Premiere's Level goes to -inf; -60 dB is inaudible under anything). */
export const SILENT = -60;

/** Volume Level keyframes (dB, timeline times) for one music clip, ducked under the speech spans. */
export function duckKeys(clip: { start: number; end: number }, speech: Span[], o: DuckOptions): Key[] {
  const attack = o.attack ?? 0.3;
  const release = o.release ?? 0.5;
  const low = o.level + o.amount;
  const pts: Array<[number, number]> = [[clip.start, o.level]];
  for (const [a, b] of mergeSpans(speech, (o.mergeGap ?? 1) + attack + release)) {
    if (b <= clip.start || a >= clip.end) continue;
    if (a - attack <= clip.start) pts[0] = [clip.start, low];
    else pts.push([a - attack, o.level], [a, low]);
    pts.push([Math.min(b, clip.end), low]);
    if (b + release < clip.end) pts.push([b + release, o.level]);
  }
  pts.push([clip.end, pts[pts.length - 1][1]]);
  const at = (t: number) => {
    for (let i = 1; i < pts.length; i++) {
      const [t1, v1] = pts[i];
      const [t0, v0] = pts[i - 1];
      if (t <= t1) return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
    return pts[pts.length - 1][1];
  };
  let out = pts;
  const fadeOut = Math.min(o.fadeOut ?? 0, (clip.end - clip.start) / 2);
  const fadeIn = Math.min(o.fadeIn ?? 0, (clip.end - clip.start) / 2);
  if (fadeOut > 0) out = [...out.filter(([t]) => t < clip.end - fadeOut), [clip.end - fadeOut, at(clip.end - fadeOut)], [clip.end, SILENT]];
  if (fadeIn > 0) out = [[clip.start, SILENT], [clip.start + fadeIn, at(clip.start + fadeIn)], ...out.filter(([t]) => t > clip.start + fadeIn)];
  // one key per time; the middle of three equal values says nothing
  const keys: Array<[number, number]> = [];
  for (const [t, v] of out) {
    const last = keys[keys.length - 1];
    if (last && Math.abs(last[0] - t) < 0.0005) last[1] = v;
    else keys.push([t, v]);
  }
  const lean = keys.filter((k, i) => i === 0 || i === keys.length - 1 || !(keys[i - 1][1] === k[1] && keys[i + 1][1] === k[1]));
  return lean.map(([t, v]) => ({ time: r3(t), value: r2(v) }));
}

export const MOVES = ["push_in", "pull_out", "ken_burns", "drift", "punch_in", "fade_in", "fade_out", "fade", "pop", "slide_in", "slide_out"] as const;
export type Move = (typeof MOVES)[number];
export const DIRECTIONS = ["left", "right", "up", "down"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** One set_param call a move makes. */
export interface ParamSet {
  effect: "Motion" | "Opacity";
  param: "Scale" | "Position" | "Opacity";
  value?: number;
  keyframes?: Key[];
}

export interface MoveOptions {
  /** push / pull / ken_burns / punch_in: % of scale; drift / ken_burns: share of the frame moved (default 0.03). */
  amount?: number;
  direction?: Direction;
  /** Seconds for fades, pops and slides. */
  duration?: number;
}

const DIR: Record<Direction, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

/**
 * The set_param calls for a move on a clip, keyed from its current Scale, Position and Opacity. Holds (push, pull,
 * Ken Burns, drift) run linear over the whole clip so they never stop; entrances and exits are eased.
 */
export function moveParams(move: Move, clip: { start: number; end: number }, cur: { scale: number; position: [number, number]; opacity: number }, o: MoveOptions = {}): ParamSet[] {
  const { start, end } = clip;
  const len = end - start;
  const d = Math.min(o.duration ?? (move === "pop" ? 0.35 : move.startsWith("slide") ? 0.5 : 0.4), len / 2);
  const s = cur.scale;
  const [px, py] = cur.position;
  const dir = DIR[o.direction ?? (move.startsWith("slide") ? "left" : "right")];
  const lin = (time: number, value: Key["value"]): Key => ({ time: r3(time), value, ease: "linear" });
  const ez = (time: number, value: Key["value"]): Key => ({ time: r3(time), value, ease: "bezier" });
  const pt = (x: number, y: number): [number, number] => [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
  switch (move) {
    case "push_in":
    case "pull_out": {
      const big = r2(s * (1 + (o.amount ?? 5) / 100));
      const [a, b] = move === "push_in" ? [s, big] : [big, s];
      return [{ effect: "Motion", param: "Scale", keyframes: [lin(start, a), lin(end, b)] }];
    }
    case "ken_burns":
    case "drift": {
      const m = move === "drift" ? (o.amount ?? 0.03) : 0.03;
      const pos: ParamSet = { effect: "Motion", param: "Position", keyframes: [lin(start, pt(px - (dir[0] * m) / 2, py - (dir[1] * m) / 2)), lin(end, pt(px + (dir[0] * m) / 2, py + (dir[1] * m) / 2))] };
      if (move === "drift") return [pos];
      // a little scale keeps the moving frame's edges outside the picture
      const big = r2(s * (1 + (o.amount ?? 8) / 100));
      return [{ effect: "Motion", param: "Scale", keyframes: [lin(start, r2(s * 1.04)), lin(end, big)] }, pos];
    }
    case "punch_in":
      return [{ effect: "Motion", param: "Scale", value: r2(s * (1 + (o.amount ?? 12) / 100)) }];
    case "fade_in":
      return [{ effect: "Opacity", param: "Opacity", keyframes: [ez(start, 0), ez(start + d, cur.opacity)] }];
    case "fade_out":
      return [{ effect: "Opacity", param: "Opacity", keyframes: [ez(end - d, cur.opacity), ez(end, 0)] }];
    case "fade":
      return [{ effect: "Opacity", param: "Opacity", keyframes: [ez(start, 0), ez(start + d, cur.opacity), ez(end - d, cur.opacity), ez(end, 0)] }];
    case "pop":
      return [{ effect: "Motion", param: "Scale", keyframes: [ez(start, 0), ez(start + d * 0.65, r2(s * 1.08)), ez(start + d, s)] }];
    case "slide_in":
    case "slide_out": {
      // from (or to) one frame away in the direction the move comes from (or goes to)
      const off = pt(px - dir[0], py - dir[1]);
      const away = pt(px + dir[0], py + dir[1]);
      const keys = move === "slide_in" ? [ez(start, off), ez(start + d, pt(px, py))] : [ez(end - d, pt(px, py)), ez(end, away)];
      return [{ effect: "Motion", param: "Position", keyframes: keys }];
    }
  }
}

/**
 * Scale (%) and Position (normalised to the frame) that fit a source frame into a sequence frame: cover fills it
 * (cropping), contain shows all of it. focus is the point of the source (0-1, from the top left) to keep centred;
 * the frame never shows past the picture's edge.
 */
export function reframe(src: { width: number; height: number }, frame: { width: number; height: number }, o: { fit?: "cover" | "contain"; focus?: [number, number] } = {}): { scale: number; position: [number, number] } {
  const k = (o.fit ?? "cover") === "cover" ? Math.max(frame.width / src.width, frame.height / src.height) : Math.min(frame.width / src.width, frame.height / src.height);
  const [u, v] = o.focus ?? [0.5, 0.5];
  const axis = (shown: number, size: number, f: number) => {
    const p = 0.5 + ((0.5 - f) * shown) / size;
    const room = Math.max(0, (shown - size) / (2 * size));
    return Math.round(Math.min(0.5 + room, Math.max(0.5 - room, p)) * 10000) / 10000;
  };
  return { scale: Math.round(k * 10000) / 100, position: [axis(src.width * k, frame.width, u), axis(src.height * k, frame.height, v)] };
}

export interface Shot {
  id: string;
  /** Current length on the timeline. */
  length: number;
  /** Most it can run: from its source in to the media's end. */
  max: number;
}

/**
 * New lengths that put every cut on a beat: shots back to back from start, each ending on the beat nearest its
 * current length, at least minLength, and within its media. A shot with no beat in reach keeps its length.
 */
export function beatCut(shots: Shot[], beats: number[], o: { start: number; minLength?: number }): Array<{ id: string; start: number; length: number; on_beat: boolean }> {
  const minLength = o.minLength ?? 1;
  const bs = [...beats].sort((a, b) => a - b);
  let t = o.start;
  return shots.map((s) => {
    const options = bs.filter((b) => b >= t + minLength - 1e-6 && b <= t + s.max + 1e-6);
    let end: number;
    let onBeat = true;
    if (options.length) end = options.reduce((best, b) => (Math.abs(b - (t + s.length)) < Math.abs(best - (t + s.length)) ? b : best));
    else {
      end = t + Math.min(s.length, s.max);
      onBeat = false;
    }
    const out = { id: s.id, start: r3(t), length: r3(end - t), on_beat: onBeat };
    t = end;
    return out;
  });
}
