// The planning behind remove_silence, duck_music, animate, reframe, cut_to_beat (src/craft.ts) and beat detection
// (src/beats.ts), without Premiere.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { analyse, RATE } from "../src/beats.ts";
import { beatCut, duckKeys, FILLER, keepRanges, moveParams, reframe, SILENT, type Word } from "../src/craft.ts";

const w = (text: string, start: number, end: number): Word => ({ text, start, end });

test("keepRanges: words with pad, long pauses and fillers cut, snapped to frames, inside the take", () => {
  const words = [w("So", 1, 1.2), w("today", 1.3, 1.7), w("we", 1.8, 1.9), w("um,", 2.0, 2.3), w("build", 2.4, 2.8), w("it.", 4.5, 4.8), w("Next", 9.5, 9.8)];
  const r = keepRanges(words, { from: 0, to: 9, pad: 0.1, minPause: 0.5, fps: 25 });
  // "So today we" | (um cut) "build" | 1.7 s pause cut | "it." | "Next" is past the take's out (9)
  assert.deepEqual(r, [[0.88, 2.0], [2.28, 2.92], [4.4, 4.92]]);
  for (const [a, b] of r) assert.ok(Math.abs(a * 25 - Math.round(a * 25)) < 1e-9 && Math.abs(b * 25 - Math.round(b * 25)) < 1e-9, "on frames");
  // fillers kept: the um no longer forces a cut
  assert.deepEqual(keepRanges(words, { from: 0, to: 9, pad: 0.1, minPause: 0.5, fps: 25, fillers: false }).slice(0, 2), [[0.88, 2.92], [4.4, 4.92]]);
  // a short pause stays
  assert.deepEqual(keepRanges([w("a", 1, 1.2), w("b", 1.5, 1.7)], { from: 0, to: 5, pad: 0.1, minPause: 0.5, fps: 25 }), [[0.88, 1.8]]);
  // widened to frames, but never past the take
  assert.deepEqual(keepRanges([w("a", 1, 1.2)], { from: 1.04, to: 1.2, pad: 0.1, fps: 25 }), [[1.04, 1.2]]);
  assert.ok(FILLER.test("Um,") && FILLER.test("uhh") && FILLER.test("hmm.") && !FILLER.test("umbrella") && !FILLER.test("a"));
});

test("duckKeys: dips under speech with attack and release, stays down across short pauses, fades", () => {
  const k = duckKeys({ start: 0, end: 30 }, [[5, 8], [8.5, 10], [20, 22]], { level: -2, amount: -15, attack: 0.3, release: 0.5, mergeGap: 1, fadeOut: 2 });
  assert.deepEqual(k, [
    { time: 0, value: -2 },
    { time: 4.7, value: -2 },
    { time: 5, value: -17 },
    { time: 10, value: -17 }, // 8-8.5 pause stays ducked
    { time: 10.5, value: -2 },
    { time: 19.7, value: -2 },
    { time: 20, value: -17 },
    { time: 22, value: -17 },
    { time: 22.5, value: -2 },
    { time: 28, value: -2 },
    { time: 30, value: SILENT },
  ]);
  // speech from the very start: ducked from the first frame; a fade-in starts silent
  const s = duckKeys({ start: 10, end: 20 }, [[9, 12]], { level: 0, amount: -12, fadeIn: 1 });
  assert.deepEqual(s.slice(0, 3), [{ time: 10, value: SILENT }, { time: 11, value: -12 }, { time: 12, value: -12 }]);
  // no speech: flat, two keys
  assert.deepEqual(duckKeys({ start: 0, end: 5 }, [], { level: -3, amount: -15 }), [{ time: 0, value: -3 }, { time: 5, value: -3 }]);
});

test("moveParams: holds are linear over the clip from the current values; entrances eased", () => {
  const clip = { start: 2, end: 7 };
  const cur = { scale: 110, position: [0.5, 0.5] as [number, number], opacity: 80 };
  assert.deepEqual(moveParams("push_in", clip, cur), [{ effect: "Motion", param: "Scale", keyframes: [{ time: 2, value: 110, ease: "linear" }, { time: 7, value: 115.5, ease: "linear" }] }]);
  assert.deepEqual(moveParams("punch_in", clip, cur), [{ effect: "Motion", param: "Scale", value: 123.2 }]);
  const fade = moveParams("fade", clip, cur)[0];
  assert.deepEqual(fade.keyframes!.map((k) => [k.time, k.value]), [[2, 0], [2.4, 80], [6.6, 80], [7, 0]]);
  const drift = moveParams("drift", clip, cur, { direction: "left" })[0];
  assert.deepEqual(drift.keyframes!.map((k) => k.value), [[0.515, 0.5], [0.485, 0.5]]);
  const slide = moveParams("slide_in", clip, cur, { direction: "down" })[0];
  assert.deepEqual(slide.keyframes!.map((k) => k.value), [[0.5, -0.5], [0.5, 0.5]], "from above, coming down");
  const pop = moveParams("pop", clip, cur)[0];
  assert.deepEqual(pop.keyframes!.map((k) => k.value), [0, 118.8, 110]);
  // a fade never takes more than half a short clip
  assert.deepEqual(moveParams("fade_in", { start: 0, end: 0.5 }, cur, { duration: 2 })[0].keyframes!.map((k) => k.time), [0, 0.25]);
});

test("reframe: cover fills (1080p into vertical = 177.78%), focus moves the window, never past the edge", () => {
  const v = reframe({ width: 1920, height: 1080 }, { width: 1080, height: 1920 });
  assert.deepEqual(v, { scale: 177.78, position: [0.5, 0.5] });
  // subject at the left third: the picture moves right, but only as far as its edge allows
  const left = reframe({ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { focus: [0.33, 0.5] });
  assert.ok(left.position[0] > 0.5 && left.position[0] < 1.08);
  const edge = reframe({ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { focus: [0, 0.5] });
  const shown = (1920 * 1.7778) / 1080;
  assert.ok(Math.abs(edge.position[0] - (0.5 + (shown - 1) / 2)) < 0.001, "left edge of the picture at the left of the frame");
  // 4K into 1080p: 50%; contain shows all of a vertical clip in a landscape frame
  assert.equal(reframe({ width: 3840, height: 2160 }, { width: 1920, height: 1080 }).scale, 50);
  assert.deepEqual(reframe({ width: 1080, height: 1920 }, { width: 1920, height: 1080 }, { fit: "contain", focus: [0.2, 0.2] }), { scale: 56.25, position: [0.5, 0.5] });
});

test("beatCut: shots back to back, each ending on the beat nearest its length, within its media", () => {
  const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6];
  const plan = beatCut(
    [
      { id: "V1.1", length: 1.8, max: 10 },
      { id: "V1.2", length: 0.6, max: 10 },
      { id: "V1.3", length: 2.2, max: 1.2 },
      { id: "V1.4", length: 3, max: 10 },
    ],
    beats,
    { start: 0, minLength: 1 },
  );
  assert.deepEqual(plan, [
    { id: "V1.1", start: 0, length: 2, on_beat: true },
    { id: "V1.2", start: 2, length: 1, on_beat: true }, // at least min_length
    { id: "V1.3", start: 3, length: 1, on_beat: true }, // only 1.2 s of media
    { id: "V1.4", start: 4, length: 2, on_beat: true }, // the beats run out at 6
  ]);
  assert.deepEqual(beatCut([{ id: "V1.1", length: 2, max: 10 }], [], { start: 3 }), [{ id: "V1.1", start: 3, length: 2, on_beat: false }]);
});

/** Kicks on the beat, quieter hi-hats between, in noise. */
function track(bpm: number, offset: number, secs: number): Float32Array {
  const s = new Float32Array(RATE * secs);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < s.length; i++) s[i] = rnd() * 0.02;
  const hit = (t: number, amp: number, f: number) => {
    const p = Math.round(t * RATE);
    for (let i = 0; i < 2000 && p + i < s.length; i++) s[p + i] += amp * Math.exp(-i / 300) * Math.sin((2 * Math.PI * f * i) / RATE);
  };
  for (let t = offset; t < secs; t += 60 / bpm) {
    hit(t, 0.9, 60);
    hit(t + 30 / bpm, 0.25, 3000);
  }
  return s;
}

test("beats: the tempo, and every beat on the kick within a frame (not the off-beat hi-hat)", () => {
  for (const [bpm, offset] of [[120, 0.13], [96, 0.4], [140, 0.05], [174, 0.2]]) {
    const r = analyse(track(bpm, offset, 20));
    assert.ok(Math.abs(r.bpm - bpm) < 1.5, `${bpm}: found ${r.bpm}`);
    const period = 60 / bpm;
    for (const b of r.beats.slice(0, 30)) {
      const k = Math.round((b - offset) / period);
      assert.ok(Math.abs(b - (offset + k * period)) < 1 / 30, `${bpm} BPM: beat at ${b.toFixed(3)} is off the kick at ${(offset + k * period).toFixed(3)}`);
    }
    assert.ok(r.beats.length >= Math.floor(((20 - offset) * bpm) / 60) - 2, `${bpm}: ${r.beats.length} beats`);
  }
  assert.throws(() => analyse(new Float32Array(RATE)), /Too little audio/);
});

test("steps: an error after some edits says what is already done; before any, it is passed on as is", async () => {
  const { steps } = await import("../src/tools/craft.ts");
  const { ToolError } = await import("../src/errors.ts");
  await assert.rejects(
    steps(async (done) => {
      done("deleted V1.1, A1.1");
      done("placed 2 of 5 pieces from 0 s");
      throw new ToolError("PR_ERROR", "Premiere did not place talk.mp4.");
    }),
    (e: { code: string; message: string; hint: string }) => {
      assert.equal(e.code, "PR_ERROR");
      assert.equal(e.message, "Premiere did not place talk.mp4. Already done: deleted V1.1, A1.1; placed 2 of 5 pieces from 0 s.");
      assert.match(e.hint, /running this again would repeat/);
      return true;
    },
  );
  await assert.rejects(steps(async () => { throw new ToolError("NOT_FOUND", "No clip V9.9."); }), (e: { message: string }) => e.message === "No clip V9.9.");
});
