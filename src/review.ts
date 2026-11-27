// review_edit's rules: what a senior editor would flag in a cut, found from the timeline itself (get_sequence),
// each clip's effects (get_clip) and the project's media paths (get_project), without rendering anything.
// Pure: src/tools/review.ts gathers the data, test/review.test.ts feeds it synthetic timelines.

export interface ClipRow {
  id: string;
  name: string;
  start: number;
  end: number;
  in: number;
  out: number;
  item_id?: string;
  speed?: number;
  enabled?: boolean;
  adjustment?: boolean;
}

export interface TrackRow {
  id: string;
  name?: string;
  muted?: boolean;
  clips: ClipRow[];
  transitions?: number;
}

export interface SequenceData {
  id?: string;
  name?: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  tracks: TrackRow[];
}

export interface Param {
  index: number;
  name: string;
  value?: unknown;
  keyframes?: number[];
}

export interface Effect {
  index: number;
  name: string;
  match_name?: string;
  params: Param[];
}

export type Severity = "warning" | "note";

export interface Issue {
  rule: string;
  severity: Severity;
  /** Timeline seconds where it is (start of the span). */
  time?: number;
  end?: number;
  clips?: string[];
  message: string;
  fix: string;
}

export interface ReviewInput {
  seq: SequenceData;
  /** Project item id -> media path (lower case is fine). */
  paths: Map<string, string>;
  /** Clip id -> its effects, for the clips get_clip was read for. */
  effects: Map<string, Effect[]>;
  /** Audio tracks that carry music; default: guessed (see guessMusic). */
  music?: string[];
}

export const STILL = /\.(png|jpe?g|tiff?|psd|heic|webp|gif|bmp|ai|eps|svg)$/i;
export const AUDIO_FILE = /\.(wav|mp3|aac|m4a|aiff?|flac|ogg|wma)$/i;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;

const isVideo = (t: TrackRow) => t.id.toUpperCase().startsWith("V");
const isOn = (c: ClipRow) => c.enabled !== false;
/** V1 is 1, V2 is 2...: higher tracks are drawn on top. */
const level = (t: TrackRow) => Number(t.id.slice(1));

function param(effects: Effect[] | undefined, effect: string, name: string): Param | undefined {
  return effects?.find((e) => e.name === effect)?.params.find((p) => p.name === name);
}

/** Merged [start, end] spans. */
function union(spans: Array<[number, number]>): Array<[number, number]> {
  const s = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Audio tracks that look like music: every clip on them is audio-only media (an audio file, not a video's sound)
 * and together they run at least 15 s or half the sequence. Voice-over recorded as a file looks the same, so the
 * review says what it assumed and takes music_tracks to correct it.
 */
export function guessMusic(seq: SequenceData, paths: Map<string, string>): string[] {
  const out: string[] = [];
  for (const t of seq.tracks) {
    if (isVideo(t) || !t.clips.length) continue;
    const audioOnly = t.clips.every((c) => AUDIO_FILE.test(paths.get(c.item_id ?? "") ?? c.name));
    const total = t.clips.reduce((n, c) => n + (c.end - c.start), 0);
    if (audioOnly && total >= Math.min(15, seq.duration / 2)) out.push(t.id);
  }
  return out;
}

export function review(input: ReviewInput): { issues: Issue[]; music: string[]; dialogue: string[] } {
  const { seq, paths, effects } = input;
  const frame = 1 / (seq.fps || 30);
  const issues: Issue[] = [];
  const add = (i: Issue) => issues.push({ ...i, ...(i.time !== undefined ? { time: r3(i.time) } : {}), ...(i.end !== undefined ? { end: r3(i.end) } : {}) });
  const video = seq.tracks.filter(isVideo);
  const audio = seq.tracks.filter((t) => !isVideo(t));
  const pathOf = (c: ClipRow) => paths.get(c.item_id ?? "") ?? c.name;
  const fxOf = (c: ClipRow) => effects.get(c.id.toUpperCase());

  // Hidden tracks and disabled clips: not in the export.
  for (const t of seq.tracks) {
    if (t.muted && t.clips.length) {
      add({ rule: "hidden_track", severity: "note", clips: t.clips.map((c) => c.id), message: `${t.id} is ${isVideo(t) ? "hidden" : "muted"}: its ${t.clips.length} clip(s) are not in the export.`, fix: "Intended? Otherwise set_track mute false." });
    }
  }
  const disabled = seq.tracks.flatMap((t) => t.clips.filter((c) => !isOn(c)));
  if (disabled.length) add({ rule: "disabled", severity: "note", clips: disabled.map((c) => c.id), message: `${disabled.length} disabled clip(s): not in the export.`, fix: "Delete them (delete_clips) or enable them (set_clip enabled true)." });

  // Black frames: times no visible video covers. Shorter than a frame: a seam between clips, a black flash.
  const visible = video.filter((t) => !t.muted).flatMap((t) => t.clips.filter((c) => isOn(c) && !c.adjustment));
  const covered = union(visible.map((c) => [c.start, c.end]));
  if (visible.length) {
    let at = 0;
    for (const [a, b] of [...covered, [seq.duration, seq.duration] as [number, number]]) {
      const gap = a - at;
      if (gap > 0.0005) {
        const tail = a >= seq.duration && at > 0;
        if (gap < frame * 0.99) {
          add({ rule: "seam", severity: "warning", time: at, end: a, message: `A gap of ${Math.round((gap / frame) * 100)}% of a frame at ${r3(at)} s: a black flash at the cut.`, fix: "Close it: set_clip start / in on the later clip by whole frames (a transition there fades through black)." });
        } else {
          add({
            rule: "black",
            severity: "warning",
            time: at,
            end: a,
            message: tail ? `Black from ${r3(at)} to ${r3(a)} s: nothing on the video tracks while the audio runs on.` : `Black for ${r1(gap)} s (${r3(at)}-${r3(a)} s): no video clip covers it.`,
            fix: tail ? "Trim the audio to the picture (set_clip end), or extend the last shot." : "Close the gap (delete_clips ripple on the next clip, or set_clip start) or fill it.",
          });
        }
      }
      at = Math.max(at, b);
    }
  }

  // Slivers: leftovers of trims and cuts.
  for (const t of video) {
    for (const c of t.clips) {
      if (isOn(c) && c.end - c.start < 0.25 - 1e-6) add({ rule: "flash", severity: "warning", time: c.start, clips: [c.id], message: `${c.id} "${c.name}" is ${Math.round((c.end - c.start) / frame)} frame(s) long: a flash frame.`, fix: "Delete it (delete_clips ripple) or extend a neighbour over it, unless it is a deliberate flash." });
    }
  }

  // Rhythm on V1, the main storyline.
  const v1 = video.find((t) => t.id.toUpperCase() === "V1");
  const shots = (v1?.clips ?? []).filter((c) => isOn(c) && c.end - c.start >= 0.25 - 1e-6);
  const short = shots.filter((c) => c.end - c.start < 1);
  if (short.length && short.length < shots.length / 2) {
    add({ rule: "short_shot", severity: "note", clips: short.map((c) => c.id), time: short[0].start, message: `${short.length} shot(s) on V1 under 1 s (${short.map((c) => `${c.id} ${r1(c.end - c.start)} s`).join(", ")}): too short to read unless cut to a fast beat.`, fix: "Lengthen them toward 1.5 s+ (set_clip in / out), or cut them on the beat on purpose." });
  }
  for (let i = 0; i + 4 <= shots.length; ) {
    let j = i + 1;
    const len = (c: ClipRow) => c.end - c.start;
    while (j < shots.length && Math.abs(len(shots[j]) - len(shots[i])) <= Math.max(0.15, len(shots[i]) * 0.1)) j++;
    if (j - i >= 4 && len(shots[i]) >= 1) {
      add({ rule: "same_length", severity: "note", time: shots[i].start, end: shots[j - 1].end, clips: shots.slice(i, j).map((c) => c.id), message: `${j - i} shots in a row of about ${r1(len(shots[i]))} s: a mechanical rhythm.`, fix: "Vary the lengths: longer on the strong moments, shorter through the action." });
      i = j;
    } else i++;
  }
  if (seq.height > seq.width && shots.length > 1 && shots[0].end - shots[0].start > 3) {
    add({ rule: "slow_open", severity: "note", time: 0, clips: [shots[0].id], message: `A vertical edit opening on a ${r1(shots[0].end - shots[0].start)} s shot: social viewers decide in 1-2 s.`, fix: "Open on the strongest moment (a hook), or cut the first shot shorter." });
  }

  // Cuts between pieces of one take on the same track: jump cuts, or cuts that change nothing.
  for (const t of video) {
    const cs = t.clips.filter(isOn);
    for (let i = 0; i + 1 < cs.length; i++) {
      const a = cs[i];
      const b = cs[i + 1];
      if (!a.item_id || a.item_id !== b.item_id || Math.abs(b.start - a.end) > frame / 2 || STILL.test(pathOf(a))) continue;
      const jump = b.in - a.out;
      const same = Math.abs(jump) < frame / 2 && (a.speed ?? 1) === (b.speed ?? 1);
      if (same) {
        add({ rule: "through_edit", severity: "note", time: a.end, clips: [a.id, b.id], message: `${a.id} and ${b.id} continue the same take at ${r3(a.end)} s: a cut that changes nothing.`, fix: "Leave it, or delete the second and extend the first (set_clip end)." });
        continue;
      }
      if (jump <= 0) continue;
      const hidden = video.some((u) => level(u) > level(t) && !u.muted && u.clips.some((c) => isOn(c) && !c.adjustment && c.start <= a.end - frame && c.end >= a.end + frame));
      const sa = param(fxOf(a), "Motion", "Scale")?.value;
      const sb = param(fxOf(b), "Motion", "Scale")?.value;
      const punch = typeof sa === "number" && typeof sb === "number" && Math.abs(sa - sb) >= 8;
      if (!hidden && !punch) {
        add({ rule: "jump_cut", severity: "warning", time: a.end, clips: [a.id, b.id], message: `Jump cut at ${r3(a.end)} s: ${a.id} and ${b.id} are the same take ${r1(jump)} s apart.`, fix: "Cover the cut with b-roll on a track above (place_clip), or punch in on the second (set_param Motion Scale about +10-15%)." });
      }
    }
  }

  // Too many transitions.
  for (const t of video) {
    const cuts = Math.max(0, t.clips.filter(isOn).length - 1);
    if ((t.transitions ?? 0) >= 3 && (t.transitions ?? 0) > cuts / 2) {
      add({ rule: "transitions", severity: "note", message: `${t.id} has ${t.transitions} transitions for ${cuts} cuts.`, fix: "Use hard cuts; keep transitions for a change of scene or time (transition remove)." });
    }
  }

  // Framing: footage scaled up past 120% goes soft (in a vertical sequence, past filling its height from a
  // landscape source of the same width class: 1080p in 1080x1920 needs 178%); stills that never move look frozen;
  // invisible clips.
  const maxScale = seq.height > seq.width ? Math.max(120, Math.round((seq.height / seq.width) * 100) + 5) : 120;
  for (const t of video) {
    for (const c of t.clips.filter(isOn)) {
      const fx = fxOf(c);
      if (!fx) continue;
      const still = STILL.test(pathOf(c));
      const scale = param(fx, "Motion", "Scale");
      if (!still && typeof scale?.value === "number" && scale.value > maxScale) {
        add({ rule: "soft_scale", severity: "warning", time: c.start, clips: [c.id], message: `${c.id} "${c.name}" is scaled to ${r1(scale.value)}%: footage softens past about ${maxScale}%.`, fix: `Scale ${maxScale}% or less, or reframe with Position instead.` });
      }
      const pos = param(fx, "Motion", "Position");
      if (still && c.end - c.start > 2 && !scale?.keyframes?.length && !pos?.keyframes?.length) {
        add({ rule: "frozen_still", severity: "warning", time: c.start, clips: [c.id], message: `${c.id} "${c.name}" is a still held ${r1(c.end - c.start)} s without movement.`, fix: `A slow push: set_param Motion Scale keyframes from 100 to about 105 over the clip (${r3(c.start)} to ${r3(c.end)} s).` });
      }
      const op = param(fx, "Opacity", "Opacity");
      if (op?.value === 0 && !op.keyframes?.length) add({ rule: "invisible", severity: "note", time: c.start, clips: [c.id], message: `${c.id} "${c.name}" has Opacity 0: it shows nothing.`, fix: "Delete it, or set Opacity back (set_param)." });
    }
  }

  // Sound.
  const music = input.music?.map((m) => m.toUpperCase()) ?? guessMusic(seq, paths);
  const onAudio = audio.filter((t) => !t.muted);
  const dialogue = onAudio.filter((t) => !music.includes(t.id.toUpperCase()) && t.clips.some(isOn)).map((t) => t.id);
  if (visible.length && !onAudio.some((t) => t.clips.some(isOn))) add({ rule: "no_audio", severity: "note", message: "The sequence has no audio.", fix: "Intended (silent social clip)? Otherwise add music or sound." });
  const speech = union(onAudio.filter((t) => dialogue.includes(t.id)).flatMap((t) => t.clips.filter(isOn).map((c) => [c.start, c.end] as [number, number])));
  const lastPicture = covered.length ? covered[covered.length - 1][1] : seq.duration;
  for (const t of onAudio) {
    for (const c of t.clips.filter(isOn)) {
      const lv = param(fxOf(c), "Volume", "Level");
      const db = typeof lv?.value === "number" ? lv.value : undefined;
      if (db !== undefined && db > 6) add({ rule: "hot_level", severity: "warning", time: c.start, clips: [c.id], message: `${c.id} "${c.name}" is boosted ${r1(db)} dB: likely to clip.`, fix: "Lower it (set_param Volume Level), or normalise the source." });
      if (!music.includes(t.id.toUpperCase()) || db === undefined) continue;
      const under = speech.some(([a, b]) => a < c.end && b > c.start);
      if (under && !lv?.keyframes?.length && db > -10) {
        add({ rule: "music_not_ducked", severity: "warning", time: c.start, clips: [c.id], message: `Music ${c.id} plays at ${r1(db)} dB under dialogue, with no level changes.`, fix: "Duck it about 12-18 dB under the speech: set_param Volume Level keyframes (down 0.3 s before each line, back up after)." });
      }
      const ends = c.end >= Math.min(seq.duration, lastPicture) - 0.5;
      const fades = lv?.keyframes?.some((k) => k >= c.end - 4);
      if (ends && !fades) add({ rule: "no_fade_out", severity: "note", time: c.end, clips: [c.id], message: `Music ${c.id} stops dead at ${r3(c.end)} s.`, fix: `Fade it out over 1-3 s: set_param Volume Level keyframes (${r3(Math.max(c.start, c.end - 2))} s at ${r1(db)} dB, ${r3(c.end)} s at -60).` });
    }
  }

  const order: Record<Severity, number> = { warning: 0, note: 1 };
  issues.sort((x, y) => order[x.severity] - order[y.severity] || (x.time ?? 0) - (y.time ?? 0));
  return { issues, music, dialogue };
}
