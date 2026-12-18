// review_edit's rules (src/review.ts) on synthetic timelines: each rule fires on the fault and stays quiet on a
// clean cut.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { guessMusic, review, type ClipRow, type Effect, type ReviewInput, type SequenceData, type TrackRow } from "../src/review.ts";
import { group } from "../src/tools/review.ts";

const FPS = 25;

/** Clips laid end to end on a track from [length, item, source in] (ids V1.1, V1.2...). */
function track(id: string, spec: Array<[start: number, end: number, item?: string, srcIn?: number, extra?: Partial<ClipRow>]>, more: Partial<TrackRow> = {}): TrackRow {
  return {
    id,
    ...more,
    clips: spec.map(([start, end, item = "v1", srcIn = 0, extra], i) => ({ id: `${id}.${i + 1}`, name: item, start, end, in: srcIn, out: srcIn + (end - start), item_id: item, ...extra })),
  };
}

function seq(tracks: TrackRow[], size: [number, number] = [1920, 1080]): SequenceData {
  const duration = Math.max(0, ...tracks.flatMap((t) => t.clips.map((c) => c.end)));
  return { id: "s1", name: "Edit", width: size[0], height: size[1], fps: FPS, duration, tracks };
}

const PATHS = new Map([
  ["v1", "/m/interview.mp4"],
  ["v2", "/m/broll.mp4"],
  ["v3", "/m/city.mov"],
  ["v4", "/m/beach.mov"],
  ["img", "/m/photo.jpg"],
  ["mus", "/m/music.wav"],
]);

const motion = (scale: number, keys?: number[]): Effect => ({ index: 1, name: "Motion", params: [{ index: 0, name: "Position", value: [0.5, 0.5] }, { index: 1, name: "Scale", value: scale, ...(keys ? { keyframes: keys } : {}) }] });
const volume = (db: number, keys?: number[]): Effect => ({ index: 0, name: "Volume", params: [{ index: 1, name: "Level", value: db, ...(keys ? { keyframes: keys } : {}) }] });

function run(s: SequenceData, effects: Record<string, Effect[]> = {}, extra: Partial<ReviewInput> = {}) {
  const res = review({ seq: s, paths: PATHS, effects: new Map(Object.entries(effects)), ...extra });
  // picture-only timelines here are silent: rules leaves no_audio out (the sound test checks it with all)
  return { ...res, rules: res.issues.map((i) => i.rule).filter((x) => x !== "no_audio"), all: res.issues.map((i) => i.rule) };
}

/** A clean 16 s edit: varied shots, interview with b-roll over its cut, music ducked and faded. */
function clean(): SequenceData {
  return seq([
    track("V2", [[5.5, 8, "v2", 3]]),
    track("V1", [[0, 3.2, "v3"], [3.2, 6.5, "v1", 10], [6.5, 9, "v1", 20], [9, 13.4, "v4"], [13.4, 16, "v3", 30]]),
    track("A1", [[3.2, 6.5, "v1", 10], [6.5, 9, "v1", 20]]),
    track("A2", [[0, 16, "mus"]]),
  ]);
}

test("a clean edit has no issues", () => {
  const r = run(clean(), { "A2.1": [volume(-14, [3, 3.2, 9, 9.3, 14, 16])] });
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.music, ["A2"]);
  assert.deepEqual(r.dialogue, ["A1"]);
});

test("black: a gap between clips, and the picture ending before the sound", () => {
  const s = seq([track("V1", [[0, 4, "v3"], [5, 8, "v4"]]), track("A2", [[0, 12, "mus"]])]);
  const r = run(s, { "A2.1": [volume(-14, [10, 12])] });
  const black = r.issues.filter((i) => i.rule === "black" || i.rule === "black_end");
  assert.deepEqual(black.map((i) => [i.rule, i.time, i.end]), [["black", 4, 5], ["black_end", 8, 12]]);
  assert.match(black[1].message, /audio runs on/);
  // covered by a clip on an upper track: no gap
  const covered = seq([track("V2", [[3.5, 5.5, "v2"]]), track("V1", [[0, 4, "v3"], [5, 8, "v4"]])]);
  assert.ok(!run(covered).rules.includes("black"));
  // a hidden upper track doesn't cover it; adjustment layers never do
  const hidden = seq([track("V2", [[3.5, 5.5, "v2"]], { muted: true }), track("V1", [[0, 4, "v3"], [5, 8, "v4"]])]);
  assert.ok(run(hidden).rules.includes("black"));
  assert.ok(run(hidden).rules.includes("hidden_track"));
  const adj = seq([track("V2", [[3.5, 5.5, "adj", 0, { adjustment: true }]]), track("V1", [[0, 4, "v3"], [5, 8, "v4"]])]);
  assert.ok(run(adj).rules.includes("black"));
});

test("seam: a gap shorter than a frame is a black flash, reported apart from black", () => {
  const s = seq([track("V1", [[0, 4, "v3"], [4.02, 8, "v4"]])]);
  const r = run(s);
  assert.deepEqual(r.rules, ["seam"]);
  assert.equal(r.issues[0].severity, "warning");
});

test("flash: a sliver of a clip; short_shot: shots under 1 s among longer ones", () => {
  const s = seq([track("V1", [[0, 3, "v3"], [3, 3.08, "v4"], [3.08, 6, "v2"], [6, 6.7, "v4", 10], [6.7, 9.5, "v3", 20]])]);
  const r = run(s);
  assert.ok(r.rules.includes("flash"));
  assert.deepEqual(r.issues.find((i) => i.rule === "flash")!.clips, ["V1.2"]);
  assert.deepEqual(r.issues.find((i) => i.rule === "short_shot")!.clips, ["V1.4"]);
  // a fast montage (most shots short) is a choice, not a fault
  const montage = seq([track("V1", [[0, 0.6, "v3"], [0.6, 1.3, "v4"], [1.3, 2, "v2"], [2, 4, "v3", 10]])]);
  assert.ok(!run(montage).rules.includes("short_shot"));
});

test("same_length: four or more shots of the same length in a row", () => {
  const s = seq([track("V1", [[0, 2, "v3"], [2, 4, "v4"], [4, 6.1, "v2"], [6.1, 8, "v3", 10], [8, 12, "v4", 10]])]);
  const r = run(s);
  const i = r.issues.find((x) => x.rule === "same_length")!;
  assert.deepEqual(i.clips, ["V1.1", "V1.2", "V1.3", "V1.4"]);
  assert.ok(!run(seq([track("V1", [[0, 2, "v3"], [2, 4, "v4"], [4, 7, "v2"], [7, 9, "v3", 10]])])).rules.includes("same_length"));
});

test("jump_cut: one take, a piece skipped, nothing over the cut; b-roll or a punch-in hides it", () => {
  const cut = () => [track("V1", [[0, 4, "v1", 0], [4, 8, "v1", 6.5]])] as TrackRow[];
  const r = run(seq(cut()));
  assert.deepEqual(r.rules, ["jump_cut"]);
  assert.match(r.issues[0].message, /2\.5 s apart/);
  assert.ok(!run(seq([track("V2", [[3, 5, "v2"]]), ...cut()])).rules.includes("jump_cut"));
  assert.ok(!run(seq(cut()), { "V1.1": [motion(100)], "V1.2": [motion(112)] }).rules.includes("jump_cut"));
  // the same scale is no punch-in
  assert.ok(run(seq(cut()), { "V1.1": [motion(100)], "V1.2": [motion(102)] }).rules.includes("jump_cut"));
  // different takes, or a gap on the timeline: not a jump cut
  assert.ok(!run(seq([track("V1", [[0, 4, "v1", 0], [4, 8, "v2", 6.5]])])).rules.includes("jump_cut"));
  // the take continuing: a cut that changes nothing
  assert.deepEqual(run(seq([track("V1", [[0, 4, "v1", 0], [4, 8, "v1", 4]])])).rules, ["through_edit"]);
});

test("transitions: more than half the cuts dissolve", () => {
  const t = track("V1", [[0, 3, "v3"], [3, 6.5, "v4"], [6.5, 9, "v2"], [9, 13, "v3", 10]], { transitions: 3 });
  assert.ok(run(seq([t])).rules.includes("transitions"));
  assert.ok(!run(seq([{ ...t, transitions: 1 }])).rules.includes("transitions"));
});

test("soft_scale past 120% (past filling the height in vertical); frozen_still; invisible clips", () => {
  const s = seq([track("V1", [[0, 4, "v3"], [4, 9, "img"], [9, 12, "v4"]])]);
  const r = run(s, { "V1.1": [motion(130)], "V1.2": [motion(100)], "V1.3": [motion(110), { index: 0, name: "Opacity", params: [{ index: 0, name: "Opacity", value: 0 }] }] });
  assert.deepEqual(r.issues.filter((i) => i.severity === "warning").map((i) => [i.rule, i.clips![0]]), [["soft_scale", "V1.1"], ["frozen_still", "V1.2"]]);
  assert.ok(r.rules.includes("invisible"));
  // a still that pushes is alive; a still scaled up is fine
  assert.ok(!run(s, { "V1.2": [motion(130, [4, 9])] }).rules.some((x) => x === "frozen_still" || x === "soft_scale"));
  // vertical: 178% fills the height from 1080p; 200% is past it
  const vert = seq([track("V1", [[0, 1.5, "v3"], [1.5, 4, "v4"]])], [1080, 1920]);
  assert.ok(!run(vert, { "V1.1": [motion(178)] }).rules.includes("soft_scale"));
  assert.ok(run(vert, { "V1.1": [motion(200)] }).rules.includes("soft_scale"));
});

test("slow_open: a vertical edit opening on a long shot", () => {
  assert.ok(run(seq([track("V1", [[0, 5, "v3"], [5, 8, "v4"]])], [1080, 1920])).rules.includes("slow_open"));
  assert.ok(!run(seq([track("V1", [[0, 5, "v3"], [5, 8, "v4"]])])).rules.includes("slow_open"));
});

test("sound: music not ducked under dialogue, no fade out, boosted levels, no audio at all", () => {
  const s = clean();
  const flat = run(s, { "A2.1": [volume(-6)] });
  assert.ok(flat.rules.includes("music_not_ducked"));
  assert.ok(flat.rules.includes("no_fade_out"));
  // quiet enough without keys: not ducked is fine; keys only near the end: still not ducked
  assert.ok(!run(s, { "A2.1": [volume(-14)] }).rules.includes("music_not_ducked"));
  assert.ok(!run(s, { "A2.1": [volume(-6, [14, 16])] }).rules.includes("no_fade_out"));
  assert.ok(run(s, { "A1.1": [volume(9)] }).rules.includes("hot_level"));
  // told the music is on A1 instead, the review treats A2 as dialogue
  assert.deepEqual(run(s, { "A2.1": [volume(-6)] }, { music: ["A1"] }).music, ["A1"]);
  assert.ok(run(seq([track("V1", [[0, 3, "v3"], [3, 6, "v4"]])])).all.includes("no_audio"));
  assert.ok(!run(s, { "A2.1": [volume(-14, [3, 16])] }).all.includes("no_audio"));
});

test("guessMusic: long audio-only files; not a video's sound", () => {
  assert.deepEqual(guessMusic(clean(), PATHS), ["A2"]);
  const shortSting = seq([track("V1", [[0, 40, "v3"]]), track("A2", [[10, 12, "mus"]])]);
  assert.deepEqual(guessMusic(shortSting, PATHS), []);
});

test("disabled clips are noted; warnings come before notes, each in time order", () => {
  const s = seq([track("V1", [[0, 4, "v3"], [4, 8, "v1", 0, { enabled: false }], [8, 10, "v4"], [10, 10.1, "v2"]])]);
  const r = run(s);
  assert.ok(r.rules.includes("disabled"));
  const sev = r.issues.map((i) => i.severity);
  assert.deepEqual(sev, [...sev].sort((a, b) => (a === b ? 0 : a === "warning" ? -1 : 1)));
});

test("group: more than three of one rule become one issue listing every clip and time", () => {
  const s = seq([track("V1", [[0, 3, "v3"], [3, 3.04, "v4"], [3.04, 6, "v2"], [6, 6.04, "v4"], [6.04, 9, "v3", 9], [9, 9.04, "v2", 9], [9.04, 12, "v4", 9], [12, 12.04, "v3", 20], [12.04, 15, "v2", 20]])]);
  const all = run(s).issues;
  assert.equal(all.filter((i) => i.rule === "flash").length, 4);
  const g = group(all).filter((i) => i.rule === "flash");
  assert.equal(g.length, 1);
  assert.equal(g[0].count, 4);
  assert.deepEqual(g[0].clips, ["V1.2", "V1.4", "V1.6", "V1.8"]);
  assert.equal(g[0].times!.length, 4);
});
