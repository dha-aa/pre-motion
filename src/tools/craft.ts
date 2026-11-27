// Editing crafts in one call each: duck_music, animate, reframe, remove_silence, beat_markers, cut_to_beat. Server
// side: they read with get_sequence / get_project / get_clip / transcribe, plan with src/craft.ts and src/beats.ts,
// and edit with the plugin's place_clip, delete_clips, set_clip, set_param and add_marker (all checked live), so
// they need nothing new from Premiere.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as z from "zod/v4";
import { analyse, decode } from "../beats.ts";
import { beatCut, DIRECTIONS, duckKeys, keepRanges, MOVES, moveParams, reframe, snap, type Span, type Word } from "../craft.ts";
import { ToolError, toErrorBody } from "../errors.ts";
import { guessMusic, type ClipRow, type Effect, type SequenceData } from "../review.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipId, clipIds, MARKER_COLORS, seconds, sequenceId, trackId } from "./schemas.ts";

const run = promisify(execFile);
const EPS = 0.001;

interface ProjectNode {
  id: string;
  path?: string;
  duration?: number;
  items?: ProjectNode[];
}

interface Media {
  path?: string;
  duration?: number;
}

function flatten(items: ProjectNode[] | undefined, out = new Map<string, Media>()): Map<string, Media> {
  for (const it of items ?? []) {
    out.set(it.id, { path: it.path, duration: it.duration });
    flatten(it.items, out);
  }
  return out;
}

/** Reads every edit tool needs: the sequence and the project's media (paths, durations). */
async function context(r: ToolRegistry, sequence_id: string | undefined, signal: AbortSignal) {
  const seq = (await r.call("get_sequence", { sequence_id }, signal)) as SequenceData & { markers?: Array<{ name?: string; time?: number; start?: number }> };
  const project = (await r.call("get_project", { depth: 20, max_items: 2000 }, signal)) as { items?: ProjectNode[] };
  const media = flatten(project.items);
  const clips = new Map<string, ClipRow & { track: string }>();
  for (const t of seq.tracks) for (const c of t.clips) clips.set(c.id.toUpperCase(), { ...c, track: t.id });
  const clip = (id: string) => {
    const c = clips.get(id.toUpperCase());
    if (!c) throw new ToolError("NOT_FOUND", `No clip ${id}.`, "get_sequence lists the clips; ids change after edits.");
    return c;
  };
  return { seq, media, clips, clip, sid: seq.id ?? sequence_id };
}

/** The other half of a linked take: clips of the same item starting and ending with it on the other kind of track. */
function partners(c: ClipRow & { track: string }, all: Map<string, ClipRow & { track: string }>, fps: number): Array<ClipRow & { track: string }> {
  const kind = c.track[0].toUpperCase();
  const tol = 0.5 / fps;
  return [...all.values()].filter((x) => x.track[0].toUpperCase() !== kind && x.item_id === c.item_id && Math.abs(x.start - c.start) < tol && Math.abs(x.end - c.end) < tol);
}

/** A param's value from get_clip's effects. */
function valueOf(effects: Effect[], effect: string, name: string): unknown {
  return effects.find((e) => e.name === effect)?.params.find((p) => p.name === name)?.value;
}

/** Where a rebuilt take goes: its own tracks, its linked half's track for the other kind. */
function tracksFor(c: ClipRow & { track: string }, linked: Array<ClipRow & { track: string }>): { video_track: string; audio_track: string } {
  const v = c.track.startsWith("V") ? c.track : linked.find((x) => x.track.startsWith("V"))?.track;
  const a = c.track.startsWith("A") ? c.track : linked.find((x) => x.track.startsWith("A"))?.track;
  return { video_track: v ?? "V1", audio_track: a ?? "A1" };
}

interface Piece {
  item_id: string;
  in: number;
  out: number;
  video_track: string;
  audio_track: string;
}

/**
 * Lays pieces of media down one after another from start with place_clip (overwrite, a source range each), each
 * starting where the last one really ended (frame-exact), and returns the clips placed. One undo step per piece.
 */
async function layDown(r: ToolRegistry, sid: string | undefined, start: number, pieces: Piece[], signal: AbortSignal, progress: (n: number) => void = () => {}): Promise<{ end: number; placed: string[][] }> {
  let t = start;
  const placed: string[][] = [];
  for (const p of pieces) {
    const res = (await r.call("place_clip", { sequence_id: sid, item_id: p.item_id, time: t, in: p.in, out: p.out, video_track: p.video_track, audio_track: p.audio_track, mode: "overwrite" }, signal)) as {
      placed: string[];
      tracks: Array<{ id: string; clips: ClipRow[] }>;
    };
    placed.push(res.placed);
    progress(placed.length);
    const ends = res.tracks.flatMap((tr) => tr.clips.filter((c) => res.placed.some((id) => id.toUpperCase() === c.id.toUpperCase())).map((c) => c.end));
    t = ends.length ? Math.max(...ends) : t + (p.out - p.in);
  }
  return { end: t, placed };
}

/** Clips that start at or after a time on any track (to close a gap), and those that cross it (left in place). */
function after(seq: SequenceData, time: number): { later: string[]; crossing: string[] } {
  const later: string[] = [];
  const crossing: string[] = [];
  for (const t of seq.tracks) {
    for (const c of t.clips) {
      if (c.start >= time - EPS) later.push(c.id);
      else if (c.end > time + EPS) crossing.push(c.id);
    }
  }
  return { later, crossing };
}

/** Width and height of a media file's picture, via ffprobe (rotation applied). */
async function frameSize(path: string): Promise<{ width: number; height: number }> {
  const ffprobe = process.env.PRE_MOTION_FFPROBE || "ffprobe";
  let out: string;
  try {
    ({ stdout: out } = await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate", "-of", "json", path]));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new ToolError("UNSUPPORTED", "reframe needs ffprobe (part of ffmpeg), which was not found.", "Install ffmpeg (brew install ffmpeg), or set PRE_MOTION_FFPROBE to ffprobe's path.");
    throw new ToolError("PR_ERROR", `ffprobe could not read ${path}.`);
  }
  const s = (JSON.parse(out) as { streams?: Array<{ width: number; height: number; tags?: { rotate?: string }; side_data_list?: Array<{ rotation?: number }> }> }).streams?.[0];
  if (!s?.width) throw new ToolError("BAD_ARGS", `${path} has no picture.`);
  const rot = Math.abs(Number(s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0)) % 180;
  return rot === 90 ? { width: s.height, height: s.width } : { width: s.width, height: s.height };
}

/** Speech spans on the timeline for some clips: their transcript words where the item has one, else the clips. */
async function speechOf(r: ToolRegistry, sid: string | undefined, clips: Array<ClipRow & { track: string }>, words: boolean, signal: AbortSignal): Promise<{ spans: Span[]; from: Record<string, "transcript" | "clip"> }> {
  const spans: Span[] = [];
  const from: Record<string, "transcript" | "clip"> = {};
  for (const c of clips) {
    if (words && c.item_id) {
      try {
        const t = (await r.call("transcribe", { action: "get", item_id: c.item_id, sequence_id: sid, clip: c.id }, signal)) as { words: Word[] };
        const inside = t.words.filter((w) => w.timeline && w.timeline[1] > c.start && w.timeline[0] < c.end);
        spans.push(...inside.map((w) => [Math.max(c.start, w.timeline![0]), Math.min(c.end, w.timeline![1])] as Span));
        from[c.id] = "transcript";
        continue;
      } catch (e) {
        if (toErrorBody(e).code !== "NOT_FOUND") throw e;
      }
    }
    spans.push([c.start, c.end]);
    from[c.id] = "clip";
  }
  return { spans, from };
}

/**
 * Runs the editing part of a tool, noting each step done: if one fails, the error says what already changed, so the
 * tool isn't simply run again over half-done work.
 */
export async function steps<T>(work: (done: (what: string) => void) => Promise<T>): Promise<T> {
  const done: string[] = [];
  try {
    return await work((what) => done.push(what));
  } catch (e) {
    if (!done.length) throw e;
    const b = toErrorBody(e);
    throw new ToolError(b.code, `${b.message} Already done: ${done.join("; ")}.`, `Read get_sequence and finish or undo by hand (Premiere's undo, one step per change): running this again would repeat the done part. ${b.hint ?? ""}`.trim());
  }
}

const REBUILT = "The take was rebuilt from source ranges (Premiere's API has no razor): effects on the original clip (grade, Motion) are not carried over; apply them after.";

export function registerCraftTools(r: ToolRegistry): void {
  r.tool(
    "duck_music",
    {
      title: "Duck music",
      description:
        "Lowers music under speech with Volume keyframes: dips amount dB (relative to level) from attack s before each line to release s after, staying down across short pauses, and fades in / out. Speech comes from the dialogue clips' transcripts (word timings) where their items have one, else from the clips themselves. Music: given clips, or guessed (long audio-only files, as review_edit does). Replaces the music's Level keyframes.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      music: clipIds.optional().describe("Music clips (default: every clip on the guessed music tracks)"),
      under: z.array(trackId).max(32).optional().describe("Audio tracks with the speech (default: the other audio tracks)"),
      amount: z.number().min(-40).max(-3).default(-15).describe("dB under speech, relative to level"),
      level: z.number().min(-40).max(6).optional().describe("Music level in dB away from speech (default: its level now)"),
      attack: z.number().min(0).max(2).default(0.3),
      release: z.number().min(0).max(3).default(0.5),
      merge_gap: z.number().min(0).max(5).default(1).describe("Pauses shorter than this stay ducked"),
      fade_in: z.number().min(0).max(10).default(0),
      fade_out: z.number().min(0).max(10).default(1.5).describe("0: no fade at the end"),
      words: z.boolean().default(true).describe("Use transcripts' word timings where there are some"),
    }),
    async (a, signal) => {
      const { seq, media, clips, clip, sid } = await context(r, a.sequence_id, signal);
      const paths = new Map([...media].flatMap(([id, m]) => (m.path ? [[id, m.path] as [string, string]] : [])));
      const musicTracks = a.music ? [...new Set(a.music.map((id) => clip(id).track))] : guessMusic(seq, paths);
      const music = a.music ? a.music.map(clip) : [...clips.values()].filter((c) => musicTracks.includes(c.track) && c.enabled !== false);
      if (!music.length) throw new ToolError("NOT_FOUND", "No music to duck.", "Pass music: the music clips' ids (get_sequence).");
      if (music.some((c) => !c.track.startsWith("A"))) throw new ToolError("BAD_ARGS", "music must be audio clips.");
      const underTracks = (a.under ?? seq.tracks.filter((t) => t.id.startsWith("A") && !musicTracks.includes(t.id) && t.clips.length).map((t) => t.id)).map((t) => t.toUpperCase());
      const speakers = [...clips.values()].filter((c) => underTracks.includes(c.track.toUpperCase()) && c.enabled !== false);
      const { spans, from } = await speechOf(r, sid, speakers, a.words, signal);
      const done = [];
      for (const m of music) {
        const fx = ((await r.call("get_clip", { sequence_id: sid, clip: m.id, effect: "Volume" }, signal)) as { effects: Effect[] }).effects;
        const now = valueOf(fx, "Volume", "Level");
        const level = a.level ?? (typeof now === "number" ? now : 0);
        const keys = duckKeys(m, spans, { level, amount: a.amount, attack: a.attack, release: a.release, mergeGap: a.merge_gap, fadeIn: a.fade_in, fadeOut: a.fade_out });
        if (keys.length > 200) throw new ToolError("BAD_ARGS", `${m.id} would need ${keys.length} keyframes (200 at most).`, "Raise merge_gap, or duck part of it by splitting the music clip.");
        await r.call("set_param", { sequence_id: sid, clip: m.id, effect: "Volume", param: "Level", keyframes: keys.map((k) => ({ ...k, ease: "bezier" })) }, signal);
        done.push({ clip: m.id, level, ducked_to: level + a.amount, keyframes: keys.length, dips: keys.filter((k, i) => i > 0 && k.value === level + a.amount && keys[i - 1].value !== k.value).length });
      }
      return { music: done, speech: { tracks: underTracks, from }, ...(speakers.length ? {} : { note: "No speech found on the under tracks: only the fades were set." }) };
    },
  );

  r.tool(
    "animate",
    {
      title: "Animate clips",
      description:
        "A ready-made move on video clips, keyed from each clip's current Scale / Position / Opacity: push_in / pull_out (Scale ±amount% over the clip, linear, so holds never freeze), ken_burns (push + drift), drift (Position), punch_in (Scale +amount%, hides a jump cut), fade_in / fade_out / fade (Opacity, duration s), pop (Scale 0 → 108% → 100%), slide_in / slide_out (from / to one frame away, direction). Replaces the keyframes of the parameters it sets (fade and push can be combined: they set different ones).",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      move: z.enum(MOVES),
      amount: z.number().min(0).max(100).optional().describe("Scale % (push 5, ken_burns 8, punch_in 12); drift: share of the frame (0.03)"),
      direction: z.enum(DIRECTIONS).optional().describe("drift / ken_burns: the way the frame moves; slides: where it comes from / goes to"),
      duration: z.number().min(0.05).max(10).optional().describe("Fades, pop, slides: seconds (default 0.4 / 0.35 / 0.5)"),
    }),
    async (a, signal) => {
      const { clip, sid } = await context(r, a.sequence_id, signal);
      const out = [];
      for (const id of a.clips) {
        const c = clip(id);
        if (!c.track.startsWith("V")) throw new ToolError("BAD_ARGS", `${id} is not a video clip.`, "animate moves pictures; Volume keyframes: duck_music or set_param.");
        const fx = ((await r.call("get_clip", { sequence_id: sid, clip: c.id }, signal)) as { effects: Effect[] }).effects;
        const num = (v: unknown, d: number) => (typeof v === "number" ? v : d);
        const pos = valueOf(fx, "Motion", "Position");
        const cur = { scale: num(valueOf(fx, "Motion", "Scale"), 100), position: (Array.isArray(pos) ? pos : [0.5, 0.5]) as [number, number], opacity: num(valueOf(fx, "Opacity", "Opacity"), 100) };
        const sets = moveParams(a.move, c, cur, { amount: a.amount, direction: a.direction, duration: a.duration });
        for (const s of sets) await r.call("set_param", { sequence_id: sid, clip: c.id, ...s }, signal);
        out.push({ clip: c.id, set: sets.map((s) => (s.keyframes ? { param: s.param, keyframes: s.keyframes.map((k) => [k.time, k.value]) } : { param: s.param, value: s.value })) });
      }
      return { move: a.move, clips: out };
    },
  );

  r.tool(
    "reframe",
    {
      title: "Reframe",
      description:
        "Fits video clips to the sequence frame by their real picture size (read with ffprobe): cover fills the frame (landscape into 9:16 vertical scales to fill the height), contain shows all of it. focus [x,y] 0-1 is the point of the source to keep centred (the subject); the frame never shows past the picture's edge. Sets Motion Scale and Position. Footage marked Scale to Frame Size in Premiere is already scaled: leave it out.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds.optional().describe("Default: every video clip with media"),
      fit: z.enum(["cover", "contain"]).default("cover"),
      focus: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.5, 0.5]).describe("Source point to centre, [x,y] 0-1 from the top left"),
    }),
    async (a, signal) => {
      const { seq, media, clips, clip, sid } = await context(r, a.sequence_id, signal);
      const targets = a.clips ? a.clips.map(clip) : [...clips.values()].filter((c) => c.track.startsWith("V") && c.enabled !== false);
      const sizes = new Map<string, { width: number; height: number }>();
      const done = [];
      const skipped = [];
      for (const c of targets) {
        if (!c.track.startsWith("V")) throw new ToolError("BAD_ARGS", `${c.id} is not a video clip.`);
        const path = media.get(c.item_id ?? "")?.path;
        if (!path) {
          skipped.push({ clip: c.id, why: "no media file (a graphic or sequence)" });
          continue;
        }
        if (!sizes.has(path)) sizes.set(path, await frameSize(path));
        const src = sizes.get(path)!;
        const v = reframe(src, { width: seq.width, height: seq.height }, { fit: a.fit, focus: a.focus });
        await r.call("set_param", { sequence_id: sid, clip: c.id, effect: "Motion", param: "Scale", value: v.scale }, signal);
        await r.call("set_param", { sequence_id: sid, clip: c.id, effect: "Motion", param: "Position", value: v.position }, signal);
        done.push({ clip: c.id, source: [src.width, src.height], scale: v.scale, position: v.position });
      }
      return { frame: [seq.width, seq.height], fit: a.fit, clips: done, ...(skipped.length ? { skipped } : {}) };
    },
  );

  r.tool(
    "remove_silence",
    {
      title: "Remove silence",
      description:
        "Cuts the pauses (and um / uh) out of a spoken take, by its transcript (transcribe it first): keeps every word with pad s around it, cuts silences of min_pause s or more, rebuilds the take from the kept source ranges back to back (video and linked audio) and closes the gap after it. punch_in alternates Scale (100% / +N%) on the pieces to hide the jump cuts. dry_run returns the plan only. The rebuilt pieces don't keep the original clip's effects.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId.describe("The take: its video or audio clip"),
      min_pause: z.number().min(0.15).max(5).default(0.5),
      pad: z.number().min(0).max(0.5).default(0.12).describe("Seconds kept before and after words"),
      fillers: z.boolean().default(true).describe("Cut um / uh / er too"),
      close_gap: z.boolean().default(true).describe("Move everything after the take left by the time saved"),
      punch_in: z.number().min(0).max(30).default(0).describe("Alternate pieces scaled up by this % (0: none)"),
      dry_run: z.boolean().default(false),
    }),
    async (a, signal) => {
      const { seq, clips, clip, sid } = await context(r, a.sequence_id, signal);
      const c = clip(a.clip);
      if (!c.item_id) throw new ToolError("BAD_ARGS", `${c.id} has no media item.`);
      if ((c.speed ?? 1) !== 1) throw new ToolError("UNSUPPORTED", `${c.id} plays at ${c.speed}x: remove_silence works on clips at normal speed.`);
      const linked = partners(c, clips, seq.fps);
      let words: Word[];
      try {
        words = ((await r.call("transcribe", { action: "get", item_id: c.item_id }, signal)) as { words: Word[] }).words;
      } catch (e) {
        if (toErrorBody(e).code === "NOT_FOUND") throw new ToolError("NOT_FOUND", `${c.name} has no transcript.`, `Transcribe it first: transcribe {"action":"transcribe","item_id":"${c.item_id}"}.`);
        throw e;
      }
      const ranges = keepRanges(words, { from: c.in, to: c.out, pad: a.pad, minPause: a.min_pause, fillers: a.fillers, fps: seq.fps });
      if (!ranges.length) throw new ToolError("NOT_FOUND", `No words in ${c.id}'s source range.`, "Check the transcript covers this part of the media (transcribe get).");
      const kept = ranges.reduce((n, [x, y]) => n + (y - x), 0);
      const removed = Math.max(0, c.end - c.start - kept);
      const plan = {
        clip: c.id,
        linked: linked.map((x) => x.id),
        pieces: ranges.length,
        kept: Math.round(kept * 100) / 100,
        removed: Math.round(removed * 100) / 100,
        ranges: ranges.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]),
      };
      if (a.dry_run) return { dry_run: true, ...plan };
      if (removed < 1 / seq.fps) return { ...plan, note: "Nothing to cut: no pause reaches min_pause." };
      const tracks = tracksFor(c, linked);
      let moved: string[] = [];
      let crossing: string[] = [];
      const laid = await steps(async (done) => {
        await r.call("delete_clips", { sequence_id: sid, clips: [c.id, ...linked.map((x) => x.id)], ripple: false }, signal);
        done(`deleted ${[c.id, ...linked.map((x) => x.id)].join(", ")}`);
        const pieces = ranges.map(([x, y]) => ({ item_id: c.item_id!, in: x, out: y, ...tracks }));
        const laid = await layDown(r, sid, c.start, pieces, signal, (n) => done(`placed ${n} of ${pieces.length} pieces from ${c.start} s`));
        const vids = laid.placed.map((ids) => ids.find((id) => id.toUpperCase().startsWith("V")));
        if (a.punch_in > 0) {
          for (const [i, v] of vids.entries()) {
            if (v && i % 2 === 1) {
              await r.call("set_param", { sequence_id: sid, clip: v, effect: "Motion", param: "Scale", value: 100 + a.punch_in }, signal);
              done(`punched in ${v}`);
            }
          }
        }
        const saved = c.end - laid.end;
        if (a.close_gap && saved > 0.5 / seq.fps) {
          const now = (await r.call("get_sequence", { sequence_id: sid }, signal)) as SequenceData;
          ({ later: moved, crossing } = after(now, c.end));
          for (let i = 0; i < moved.length; i += 200) {
            await r.call("set_clip", { sequence_id: sid, clips: moved.slice(i, i + 200), shift: -snap(saved, seq.fps) }, signal);
            done(`moved ${Math.min(moved.length, i + 200)} later clips left`);
          }
        }
        return laid;
      });
      const saved = c.end - laid.end;
      const final = (await r.call("get_sequence", { sequence_id: sid, tracks: [tracks.video_track, tracks.audio_track] }, signal)) as SequenceData;
      return {
        ...plan,
        ranges: undefined,
        start: c.start,
        end: Math.round(laid.end * 1000) / 1000,
        ...(moved.length ? { closed_gap: { shifted: moved.length, by: -Math.round(saved * 1000) / 1000 } } : {}),
        ...(crossing.length ? { left_in_place: crossing, why: "they cross the take's old end: check them" } : {}),
        note: REBUILT,
        tracks: final.tracks,
      };
    },
  );

  r.tool(
    "beat_markers",
    {
      title: "Beat markers",
      description:
        "Finds the beats of a music clip (ffmpeg decodes its file; tempo from onsets) and puts sequence markers on them, named Beat (every: every Nth beat, e.g. 2 or 4 for cuts on bars). Returns the tempo and the beat times on the timeline; cut_to_beat uses the markers. markers false only returns the times.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId.describe("The music's audio clip"),
      every: z.number().int().min(1).max(16).default(1),
      markers: z.boolean().default(true),
      color: z.enum(MARKER_COLORS).default("yellow"),
    }),
    async (a, signal) => {
      const { media, clip, sid } = await context(r, a.sequence_id, signal);
      const c = clip(a.clip);
      if ((c.speed ?? 1) !== 1) throw new ToolError("UNSUPPORTED", `${c.id} plays at ${c.speed}x: beats are found on clips at normal speed.`);
      const path = media.get(c.item_id ?? "")?.path;
      if (!path) throw new ToolError("BAD_ARGS", `${c.id} has no media file.`);
      const { bpm, beats } = analyse(await decode(path, c.in, c.end - c.start, undefined, signal));
      const times = beats
        .map((t) => Math.round((c.start + t) * 1000) / 1000)
        .filter((t) => t < c.end)
        .filter((_, i) => i % a.every === 0);
      if (times.length > 400) throw new ToolError("BAD_ARGS", `${times.length} beats: too many markers.`, "Raise every (2, 4), or pass markers false for the times only.");
      const out = { clip: c.id, bpm, every: a.every, beats: times.length, times };
      if (!a.markers || !times.length) return out;
      // all in one step; if Premiere refuses markers, the beats are still worth having (cut_to_beat takes them)
      try {
        await r.call("add_marker", { sequence_id: sid, times, name: "Beat", color: a.color }, signal);
      } catch (e) {
        const b = toErrorBody(e);
        // after part of the change Premiere may have added the markers and failed only reading them back
        const partly = /had already made/.test(b.message);
        return {
          ...out,
          markers_failed: b.message,
          note: partly
            ? "Premiere may have added the markers and failed reading them back: check get_sequence's markers before adding them again. cut_to_beat also takes these times as beats."
            : "No markers were added: pass these times to cut_to_beat as beats, or run beat_markers again in a minute.",
        };
      }
      return { ...out, markers: "Beat" };
    },
  );

  r.tool(
    "cut_to_beat",
    {
      title: "Cut to beat",
      description:
        "Lays video clips back to back from start so every cut lands on a beat: each shot ends on the beat nearest its current length, at least min_length, within its media. Beats: the given times, or the sequence's Beat markers (beat_markers). Rebuilds the shots from their source ranges (with linked audio); refuses when other clips are in the way unless overwrite. dry_run returns the plan.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: z.array(clipId).min(2).max(200).describe("Video clips, in the order they play"),
      beats: z.array(seconds).max(2000).optional().describe("Timeline times (default: markers named Beat)"),
      every: z.number().int().min(1).max(16).default(1).describe("Cut only on every Nth beat"),
      start: seconds.optional().describe("Default: where the first clip starts"),
      min_length: z.number().min(0.2).max(20).default(1),
      overwrite: z.boolean().default(false),
      dry_run: z.boolean().default(false),
    }),
    async (a, signal) => {
      const { seq, media, clips, clip, sid } = await context(r, a.sequence_id, signal);
      const shots = a.clips.map(clip);
      if (shots.some((c) => !c.track.startsWith("V"))) throw new ToolError("BAD_ARGS", "clips must be video clips.");
      if (shots.some((c) => (c.speed ?? 1) !== 1)) throw new ToolError("UNSUPPORTED", "cut_to_beat works on clips at normal speed.");
      const marked = (seq.markers ?? []).filter((m) => (m.name ?? "").toLowerCase() === "beat").map((m) => m.time ?? m.start ?? 0);
      const all = (a.beats ?? marked).slice().sort((x, y) => x - y);
      if (!all.length) throw new ToolError("NOT_FOUND", "No beats.", "Run beat_markers on the music first, or pass beats.");
      const beats = all.filter((_, i) => i % a.every === 0);
      const start = a.start ?? shots[0].start;
      const plan = beatCut(
        shots.map((c) => ({ id: c.id, length: c.end - c.start, max: Math.max(c.end - c.start, (media.get(c.item_id ?? "")?.duration ?? c.out) - c.in) })),
        beats,
        { start, minLength: a.min_length },
      );
      const end = plan.length ? plan[plan.length - 1].start + plan[plan.length - 1].length : start;
      const linked = shots.flatMap((c) => partners(c, clips, seq.fps));
      const mine = new Set([...shots, ...linked].map((c) => c.id.toUpperCase()));
      const tracks = new Set([...shots, ...linked].map((c) => c.track));
      const inTheWay = [...clips.values()].filter((c) => tracks.has(c.track) && !mine.has(c.id.toUpperCase()) && c.start < end - EPS && c.end > start + EPS).map((c) => c.id);
      const summary = { start, end: Math.round(end * 1000) / 1000, on_beat: plan.filter((p) => p.on_beat).length, shots: plan.map((p) => ({ clip: p.id, start: p.start, length: p.length, ...(p.on_beat ? {} : { on_beat: false }) })) };
      if (a.dry_run) return { dry_run: true, ...summary, ...(inTheWay.length ? { in_the_way: inTheWay } : {}) };
      if (inTheWay.length && !a.overwrite) throw new ToolError("EXISTS", `Clips are in the way of the new cut (${start}-${summary.end} s): ${inTheWay.join(", ")}.`, "Move them, pass other start, or overwrite true to cut over them.");
      const realEnd = await steps(async (done) => {
        await r.call("delete_clips", { sequence_id: sid, clips: [...mine], ripple: false }, signal);
        done(`deleted ${[...mine].join(", ")}`);
        // each shot from where the last one really ended (frames round) to its planned beat, so cuts don't drift
        let t = start;
        for (const [i, p] of plan.entries()) {
          const c = shots[i];
          const tr = tracksFor(c, partners(c, clips, seq.fps));
          const len = Math.max(1 / seq.fps, p.start + p.length - t);
          t = (await layDown(r, sid, t, [{ item_id: c.item_id!, in: c.in, out: c.in + len, ...tr }], signal)).end;
          done(`placed ${i + 1} of ${plan.length} shots from ${start} s`);
        }
        return t;
      });
      return { ...summary, end: Math.round(realEnd * 1000) / 1000, note: REBUILT.replace("The take was", "The shots were") };
    },
  );
}
