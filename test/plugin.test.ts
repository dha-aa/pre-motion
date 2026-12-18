// The plugin's commands, run in a vm against the fake Premiere (test/fake-ppro.ts).
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPlugin } from "./plugin-harness.ts";

/** A project with two videos and a music file imported, and an empty active 1920x1080 sequence. */
async function setup(opts: { razor?: boolean; ame?: boolean; mogrtText?: boolean; settling?: boolean } = {}) {
  const h = loadPlugin(opts);
  const run = h.plugin.commands;
  const imp = await run.import_media({ paths: ["/media/a.mp4", "/media/b.mp4", "/media/music.wav"] });
  const [a, b, music] = imp.items.map((i: { id: string }) => i.id);
  const seq = await run.create_sequence({ name: "Edit" });
  return { ...h, run, a, b, music, seq };
}

async function rejects(p: Promise<unknown>, code: string, re?: RegExp) {
  await assert.rejects(p, (e: { code: string; message: string; hint?: string }) => {
    assert.equal(e.code, code, e.message);
    if (re) assert.match(`${e.message} ${e.hint ?? ""}`, re);
    return true;
  });
}

const clipsOf = (r: { tracks: Array<{ id: string; clips: any[] }> }, track: string) => r.tracks.find((t) => t.id === track)!.clips;
/** A track as it is now (edits return only what they changed). */
const trackNow = async (run: Record<string, (a: any) => Promise<any>>, track: string) => clipsOf(await run.get_sequence({ tracks: [track] }), track);
const trackOf = (r: { tracks: Array<{ id: string }> }, track: string) => r.tracks.find((t) => t.id === track) as any;

test("get_project lists sequences and the bin tree; nothing open is NOT_FOUND", async () => {
  const { run, seq, a } = await setup();
  const p = await run.get_project({ depth: 3, max_items: 200 });
  assert.equal(p.name, "Test.prproj");
  assert.equal(p.premiere, "26.5.2");
  assert.deepEqual(p.sequences.map((s: any) => [s.id, s.name, s.active]), [[seq.id, "Edit", true]]);
  const clip = p.items.find((i: any) => i.id === a);
  assert.deepEqual(clip, { id: a, name: "a.mp4", kind: "clip", path: "/media/a.mp4", duration: 10 });
  assert.equal(p.items.find((i: any) => i.name === "Edit").kind, "sequence");
  const capped = await run.get_project({ depth: 3, max_items: 2 });
  assert.equal(capped.items.length, 2);
  assert.equal(capped.items_not_shown, 2);
  const none = await run.get_project({ depth: 0 });
  assert.equal(none.items, undefined);
});

test("bins: create, move into, rename, label, delete", async () => {
  const { run, a, project } = await setup();
  const bin = await run.create_bin({ name: "Footage" });
  assert.equal(bin.kind, "bin");
  const moved = await run.edit_item({ item_id: a, move_to: bin.id, name: "A-roll", label: "mango" });
  assert.equal(moved.name, "A-roll");
  assert.equal(moved.bin, "Footage");
  const tree = await run.get_project({ depth: 3, max_items: 100 });
  assert.deepEqual(tree.items.find((i: any) => i.id === bin.id).items.map((i: any) => i.name), ["A-roll"]);
  const del = await run.edit_item({ item_id: a, delete: true });
  assert.deepEqual(del.deleted, { id: a, name: "A-roll", kind: "clip" });
  await rejects(run.edit_item({ item_id: a, name: "x" }), "NOT_FOUND");
  await rejects(run.edit_item({ item_id: bin.id, delete: true, name: "x" }), "BAD_ARGS");
  await rejects(run.create_bin({ name: "x", parent_id: (await run.get_project({ depth: 3 })).items.find((i: any) => i.kind === "clip").id }), "BAD_ARGS", /not a bin/);
  // Every change ran inside lockedAccess (the fake throws otherwise) and was committed.
  assert.ok(project.root.items.length > 0);
});

test("place_clip overwrite and insert, with a source range; returns the new clip ids", async () => {
  const { run, a, b, project } = await setup();
  const r1 = await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1", mode: "overwrite" });
  assert.deepEqual(r1.placed, ["V1.1", "A1.1"]);
  // edits list clips briefly (id, name, timing); get_sequence has the rest
  assert.deepEqual(clipsOf(r1, "V1").map((c: any) => [c.id, c.start, c.end, c.item_id]), [["V1.1", 0, 10, undefined]]);
  assert.equal(clipsOf(await run.get_sequence({ tracks: ["V1"] }), "V1")[0].item_id, a);
  // Insert at 4 s pushes the rest of the first clip right.
  const r2 = await run.place_clip({ item_id: b, time: 4, video_track: "V1", audio_track: "A1", mode: "insert", in: 2, out: 5 });
  assert.deepEqual(clipsOf(r2, "V1").map((c: any) => [c.start, c.end, c.in]), [[0, 4, 0], [4, 7, 2], [7, 13, 4]]);
  // The project item's own in/out are put back.
  const item = project.root.items.find((i) => i.getId() === b)!;
  assert.deepEqual([item.inPoint, item.outPoint], [0, 10]);
  await rejects(run.place_clip({ item_id: "nope", video_track: "V1", audio_track: "A1" }), "NOT_FOUND");
});

test("clips are numbered left to right whatever order Premiere returns them in", async () => {
  const { run, a, b } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  await run.place_clip({ item_id: b, time: 10, video_track: "V1", audio_track: "A1" });
  const s = await run.get_sequence({});
  assert.deepEqual(clipsOf(s, "V1").map((c: any) => [c.id, c.name]), [["V1.1", "a.mp4"], ["V1.2", "b.mp4"]]);
  assert.deepEqual(s.tracks.map((t: any) => t.id), ["V3", "V2", "V1", "A1", "A2", "A3"]);
  assert.equal(s.duration, 20);
  const only = await run.get_sequence({ tracks: ["V1"], from: 12 });
  assert.deepEqual(only.tracks.map((t: any) => [t.id, t.clips.length]), [["V1", 1]]);
});

test("set_clip moves, trims, renames and disables in one undo step", async () => {
  const { run, a, state } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const before = state.transactions.length;
  const r = await run.set_clip({ clips: ["V1.1"], start: 2, end: 9, name: "Hook", enabled: false });
  assert.equal(state.transactions.length, before + 1);
  assert.deepEqual(clipsOf(r, "V1")[0], { id: "V1.1", name: "Hook", start: 2, end: 9, in: 0, out: 7 });
  assert.deepEqual(clipsOf(await run.get_sequence({ tracks: ["V1"] }), "V1")[0], { id: "V1.1", name: "Hook", start: 2, end: 9, in: 0, out: 7, item_id: a, enabled: false });
  const headTrim = await run.set_clip({ clips: ["V1.1"], in: 1 });
  assert.deepEqual([clipsOf(headTrim, "V1")[0].start, clipsOf(headTrim, "V1")[0].end], [3, 9], "in trims the head");
  // 1.0123 s is not a frame at 30 fps: the trim moves by whole frames (1 s = 30 frames), so the cut stays on a frame.
  const offFrame = await run.set_clip({ clips: ["V1.1"], in: 2.0123 });
  assert.equal(clipsOf(offFrame, "V1")[0].start, 4);
  const shifted = await run.set_clip({ clips: ["V1.1", "A1.1"], shift: 1 });
  assert.equal(clipsOf(shifted, "V1")[0].start, 5);
  assert.equal(clipsOf(shifted, "A1")[0].start, 1);
  await rejects(run.set_clip({ clips: ["V1.9"], name: "x" }), "NOT_FOUND", /has no clip V1.9/);
  await rejects(run.set_clip({ clips: ["V1.1", "V1.1"], shift: 1 }), "BAD_ARGS", /twice/);
  await rejects(run.set_clip({ clips: ["V9.1"], shift: 1 }), "NOT_FOUND", /no track V9/);
});

test("delete_clips with and without ripple", async () => {
  const { run, a, b } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  await run.place_clip({ item_id: b, time: 10, video_track: "V1", audio_track: "A1" });
  await run.place_clip({ item_id: a, time: 20, video_track: "V1", audio_track: "A1" });
  const gap = await run.delete_clips({ clips: ["V1.2"], ripple: false });
  assert.deepEqual(gap.deleted, ["V1.2"]);
  // only what changed: nothing new, the last clip's id moved down one, two clips left
  assert.deepEqual(trackOf(gap, "V1"), { id: "V1", clips: [], moved: ["V1.3 -> V1.2"], count: 2 });
  assert.deepEqual((await trackNow(run, "V1")).map((c: any) => c.start), [0, 20]);
  const rippled = await run.delete_clips({ clips: ["V1.1", "A1.1"], ripple: true });
  assert.deepEqual(clipsOf(rippled, "V1").map((c: any) => [c.id, c.start]), [["V1.1", 10]], "the rippled clip moved: listed");
});

test("duplicate_clip copies to the track above", async () => {
  const { run, a } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const r = await run.duplicate_clip({ clip: "V1.1", offset: 2, tracks: 1, mode: "overwrite" });
  assert.equal(r.copy, "V2.1");
  assert.deepEqual(clipsOf(r, "V2").map((c: any) => [c.start, c.end]), [[2, 12]]);
});

test("split_clip without a razor (Premiere 27): copies, trims, moves; both parts keep their effects and keyframes", async () => {
  const old = await setup();
  await old.run.place_clip({ item_id: old.a, time: 0, video_track: "V1", audio_track: "A1" });
  await old.run.place_clip({ item_id: old.b, time: 10, video_track: "V1", audio_track: "A1" });
  await old.run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 1, value: 100 }, { time: 8, value: 130 }] });
  const s = await old.run.split_clip({ time: 4 });
  assert.deepEqual(s.split, ["V1.1", "A1.1"]);
  assert.deepEqual(clipsOf(s, "V1").map((c: any) => [c.id, c.start, c.end, c.in, c.out]), [["V1.1", 0, 4, 0, 4], ["V1.2", 4, 10, 4, 10]], "the two parts");
  assert.deepEqual(trackOf(s, "V1").moved, ["V1.2 -> V1.3"], "the next clip's id moved up one");
  assert.deepEqual((await trackNow(old.run, "V1")).map((c: any) => [c.start, c.end, c.in, c.out]), [[0, 4, 0, 4], [4, 10, 4, 10], [10, 20, 0, 10]]);
  assert.deepEqual((await trackNow(old.run, "A1")).map((c: any) => [c.start, c.end, c.in]), [[0, 4, 0], [4, 10, 4], [10, 20, 0]]);
  const keys = async (id: string) => (await old.run.edit_keyframes({ clip: id, effect: "Motion", param: "Scale" })).keyframes.map((k: any) => [k.time, k.value]);
  assert.deepEqual(await keys("V1.2"), [[1, 100], [8, 130]], "the second part keeps the animation at the same times");
  // the parts are separate clips: changing one leaves the other
  await old.run.set_param({ clip: "V1.2", effect: "Motion", param: "Scale", value: 150 });
  assert.deepEqual(await keys("V1.1"), [[1, 100], [8, 130]]);
  await rejects(old.run.split_clip({ time: 30 }), "NOT_FOUND", /No clip crosses/);
  const { run, a } = await setup({ razor: true });
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const r = await run.split_clip({ time: 4 });
  assert.deepEqual(clipsOf(r, "V1").map((c: any) => [c.start, c.end, c.in]), [[0, 4, 0], [4, 10, 4]]);
  assert.equal(clipsOf(r, "A1").length, 2);
});

test("transition: default cross dissolve at both ends, then removed", async () => {
  const { run, a } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const r = await run.transition({ clips: ["V1.1"], at: "both", duration: 1 });
  assert.equal(r.transition, "AE.ADBE Cross Dissolve New");
  assert.equal(r.tracks[0].transitions, 2);
  const dip = await run.transition({ clips: ["V1.1"], at: "end", name: "dip black", duration: 0.5, remove: false });
  assert.equal(dip.transition, "AE.ADBE Dip To Black");
  const gone = await run.transition({ clips: ["V1.1"], at: "both", remove: true });
  assert.equal(gone.tracks[0].transitions, undefined);
  await rejects(run.transition({ clips: ["V1.1"], name: "swirl" }), "NOT_FOUND", /No video transition/);
});

test("effects: list, apply, read, set a value, keyframe, remove", async () => {
  const { run, a } = await setup();
  await run.place_clip({ item_id: a, time: 2, video_track: "V1", audio_track: "A1" });
  const list = await run.list_effects({ kind: "video", query: "blur" });
  assert.deepEqual(list.effects, [{ name: "Gaussian Blur", match_name: "AE.ADBE Gaussian Blur 2" }]);
  const applied = await run.apply_effect({ clips: ["V1.1"], effect: "Gaussian Blur" });
  assert.equal(applied.effect, "AE.ADBE Gaussian Blur 2");
  assert.deepEqual(applied.clips[0].effects, ["0 Opacity", "1 Motion", "2 Gaussian Blur"]);
  const set = await run.set_param({ clip: "V1.1", effect: "gaussian", param: "blurriness", value: 12 });
  assert.deepEqual(set.param, { index: 0, name: "Blurriness", value: 12 });
  // Scale keyframes at timeline times 2 s and 4 s (clip starts at 2 with in 0: param times 0 and 2).
  const kf = await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 2, value: 100 }, { time: 4, value: 106, ease: "linear" }] });
  assert.deepEqual(kf.param.keyframes, [2, 4]);
  const pos = await run.set_param({ clip: "V1.1", effect: 1, param: 0, value: [0.5, 0.4] });
  assert.deepEqual(pos.param.value, [0.5, 0.4]);
  const clip = await run.get_clip({ clip: "V1.1", time: 4 });
  const motion = clip.effects[1];
  assert.deepEqual(motion.params.map((p: any) => p.index), [0, 1, 3], "the unnamed placeholder is left out, indexes kept");
  assert.deepEqual(motion.params[1], { index: 1, name: "Scale", value: 106, keyframes: [2, 4] });
  // A constant value replaces the animation.
  const flat = await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", value: 120 });
  assert.equal(flat.param.keyframes, undefined);
  await rejects(run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", keyframes: [{ time: 2, value: 1 }] }), "UNSUPPORTED");
  await rejects(run.set_param({ clip: "V1.1", effect: "Motion", param: "Skew", value: 1 }), "NOT_FOUND", /Position/);
  const removed = await run.remove_effect({ clips: ["V1.1"], effect: "Gaussian Blur" });
  assert.equal(removed.removed, "Gaussian Blur");
  await rejects(run.remove_effect({ clips: ["V1.1"], effect: "Motion" }), "BAD_ARGS", /built into every clip/);
});

test("audio: effects by display name, volume in dB; video effects refuse audio clips", async () => {
  const h = await setup();
  const { run, music } = h;
  await run.place_clip({ item_id: music, time: 0, video_track: "V1", audio_track: "A2" });
  const fx = await run.apply_effect({ clips: ["A2.1"], effect: "Vocal Enhancer" });
  assert.deepEqual(fx.clips[0].effects, ["0 Volume", "1 Vocal Enhancer"]);
  const level = (await run.get_clip({ clip: "A2.1", effect: "Volume" })).effects[0].params.find((p: any) => p.name === "Level");
  assert.equal(level.value, 0, "0.1778 linear is shown as 0 dB");
  const duck = await run.set_param({ clip: "A2.1", effect: "Volume", param: "Level", keyframes: [{ time: 1, value: 0 }, { time: 2, value: -12 }] });
  assert.deepEqual(duck.param.keyframes, [1, 2]);
  const raw = [...h.project.active!.audio[1].items[0].chain.components[0].params[1].keyframes.values()] as number[];
  assert.deepEqual(raw.map((v) => Math.round(v * 10000) / 10000), [0.1778, 0.0447], "stored as Premiere's linear gain");
  const flat = await run.set_param({ clip: "A2.1", effect: "Volume", param: "Level", value: -6 });
  assert.equal(flat.param.value, -6);
  await rejects(run.apply_effect({ clips: ["A2.1"], effect: "Reverb" }), "NOT_FOUND");
});

test("mogrt on Premiere 27: an After Effects template's text is a parameter (MogrtText)", async () => {
  const { run } = await setup({ mogrtText: true });
  const r = await run.insert_mogrt({ path: "/ae-templates/Lower Third.mogrt", time: 1, video_track: "V2", audio_track: "A1" });
  assert.deepEqual(r.placed, ["V2.1"]);
  const t = await run.set_param({ clip: "V2.1", effect: "Graphic Parameters", param: "Title Text", value: "Hello there" });
  assert.equal(t.param.value, "Hello there");
});

test("mogrt on Premiere 27: a Premiere text layer's text still can't be set, and the error says why (seen live, 27.0)", async () => {
  const { run } = await setup({ mogrtText: true });
  await run.insert_mogrt({ path: "/presets/Basic Title.mogrt", time: 1, video_track: "V2", audio_track: "A1" });
  await rejects(run.set_param({ clip: "V2.1", effect: "Text", param: "Source Text", value: "Hello" }), "UNSUPPORTED", /Premiere text layer.*even in Premiere 27.*After Effects/s);
});

test("mogrt on Premiere 26.5: insert waits for the Text effect; setting the text says it needs 27", async () => {
  const { run } = await setup();
  await run.insert_mogrt({ path: "/presets/Basic Title.mogrt", time: 1, video_track: "V2", audio_track: "A1" });
  const fx = (await run.get_clip({ clip: "V2.1" })).effects.map((e: any) => e.name);
  assert.deepEqual(fx, ["Opacity", "Motion", "Vector Motion", "Text"], "the Text effect has loaded when insert_mogrt returns");
  await rejects(run.set_param({ clip: "V2.1", effect: "Text", param: "Source Text", value: "Hello" }), "UNSUPPORTED", /27/);
});

test("sequences: from media, size and fps, in/out, work area, playhead, rename, track", async () => {
  const { run, a, b, seq } = await setup();
  const made = await run.create_sequence({ name: "Vertical", item_ids: [a, b], width: 1080, height: 1920, fps: 30 });
  assert.deepEqual([made.width, made.height, made.fps, made.duration], [1080, 1920, 30, 20]);
  const s = await run.set_sequence({ sequence_id: seq.id, activate: true, name: "Main", in: 1, out: 5, work_area: [0, 4], playhead: 3 });
  assert.deepEqual([s.name, s.in_out, s.playhead], ["Main", [1, 5], 3]);
  const g = await run.get_sequence({ sequence_id: seq.id });
  assert.deepEqual(g.work_area, [0, 4]);
  const t = await run.set_track({ track: "A1", name: "Dialogue", mute: true });
  assert.deepEqual(t, { id: "A1", name: "Dialogue", muted: true });
  await rejects(run.get_sequence({ sequence_id: "nope" }), "NOT_FOUND");
  const proj = await run.get_project({ depth: 0 });
  assert.ok(proj.sequences.find((x: any) => x.id === seq.id).active);
  const del = await run.edit_item({ item_id: proj.sequences.find((x: any) => x.id === made.id).item_id, delete: true });
  assert.equal(del.deleted.kind, "sequence");
});

test("markers on a sequence and on a clip: add, list, edit, move, delete", async () => {
  const { run, a } = await setup();
  const m1 = await run.add_marker({ time: 5, name: "Beat", type: "comment", color: "red", duration: 0 });
  assert.deepEqual({ ...m1, guid: undefined }, { index: 0, name: "Beat", time: 5, color: "red", guid: undefined });
  await run.add_marker({ time: 1, name: "Intro", type: "chapter", comment: "Chapter 1", duration: 0 });
  const s = await run.get_sequence({});
  assert.deepEqual(s.markers.map((m: any) => [m.index, m.name, m.type]), [[0, "Intro", "chapter"], [1, "Beat", undefined]]);
  const moved = await run.edit_marker({ marker: m1.guid, time: 0.5, name: "Drop" });
  assert.deepEqual([moved.index, moved.name, moved.time], [0, "Drop", 0.5]);
  const gone = await run.edit_marker({ marker: 1, delete: true });
  assert.equal(gone.deleted.name, "Intro");
  const recoloured = await run.edit_marker({ marker: 0, color: "yellow" });
  assert.equal(recoloured.color, "yellow", "found again after the transaction invalidated it");
  const onClip = await run.add_marker({ item_id: a, time: 2, name: "Good take", type: "comment", duration: 0 });
  assert.equal(onClip.name, "Good take");
  await rejects(run.edit_marker({ marker: 7, name: "x" }), "NOT_FOUND");
});

test("preview_frame writes one PNG per time into the folder it is given", async () => {
  const { run, a } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const dir = mkdtempSync(join(tmpdir(), "prm-frames-"));
  const r = await run.preview_frame({ times: [1, 2.51], width: 320, dir });
  assert.deepEqual([r.width, r.height], [320, 180]);
  assert.deepEqual(r.frames, [{ time: 1, file: "frame-1.png" }, { time: 2.5, file: "frame-2.png" }]);
  assert.ok(existsSync(join(dir, "frame-2.png")));
});

test("export_sequence checks the preset's extension; queue needs Media Encoder", async () => {
  const { run, a, exported } = await setup();
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  const out = join(mkdtempSync(join(tmpdir(), "prm-out-")), "cut.mp4");
  await rejects(run.export_sequence({ output: out.replace(".mp4", ".mov"), preset: "/p/H264 Match.epr" }), "BAD_ARGS", /writes \.mp4/);
  const r = await run.export_sequence({ output: out, preset: "/p/H264 Match.epr", mode: "now" });
  assert.equal(r.output, out);
  assert.equal(readFileSync(out).length, 1024);
  assert.deepEqual(exported, [out]);
  const noAme = await setup({ ame: false });
  await rejects(noAme.run.export_sequence({ output: out, preset: "/p/H264.epr", mode: "queue" }), "UNSUPPORTED");
});

test("run_script runs code with ppro and the project in scope", async () => {
  const { run } = await setup();
  const r = await run.run_script({ code: "const s = await project.getSequences(); return { n: s.length, name: s[0].name, ticks: ppro.TickTime.createWithSeconds(1).ticks };" });
  assert.deepEqual(r, { n: 1, name: "Edit", ticks: "254016000000" });
  assert.deepEqual(await run.run_script({ code: "1 + 1;" }), { done: true });
});

test("save and open", async () => {
  const { run, project } = await setup();
  assert.deepEqual(await run.save_project({}), { saved: "/projects/Test.prproj" });
  assert.deepEqual(await run.save_project({ path: "/projects/Copy.prproj" }), { saved: "/projects/Copy.prproj" });
  assert.equal(project.saved, "/projects/Copy.prproj");
  assert.deepEqual(await run.open_project({ path: "/projects/Other.prproj" }), { name: "Other.prproj", path: "/projects/Other.prproj" });
});

test("no project, no active sequence", async () => {
  const h = loadPlugin();
  await rejects(h.plugin.commands.get_sequence({}), "NOT_FOUND", /No sequence is active/);
  h.premierepro.Project.getActiveProject = async () => null as never;
  await rejects(h.plugin.commands.get_project({ depth: 1 }), "NOT_FOUND", /No project/);
});

test("a parameter Premiere is still settling after a transaction is tried again, and applied once (seen live, 27.0)", async () => {
  const { run, a, music, state } = await setup({ settling: true });
  await run.place_clip({ item_id: a, time: 0 });
  await run.place_clip({ item_id: music, time: 0, audio_track: "A2" });
  // the live case: trim, then keyframes on the same clip straight after
  await run.set_clip({ clips: ["A2.1"], end: 8 });
  const before = state.transactions.length;
  const kf = await run.set_param({ clip: "A2.1", effect: "Volume", param: "Level", keyframes: [{ time: 0, value: -15 }, { time: 6, value: -15 }, { time: 8, value: -60 }] });
  assert.deepEqual(kf.param.keyframes, [0, 6, 8]);
  assert.deepEqual(state.transactions.slice(before), ["MCP: clear keyframes", "MCP: add keyframes", "MCP: keyframe interpolation"], "each step once");
  const v = await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", value: 112 });
  assert.equal(v.param.value, 112);
  const listed = await run.edit_keyframes({ clip: "A2.1", effect: "Volume", param: "Level" });
  assert.deepEqual(listed.keyframes.map((k: { ease: string }) => k.ease), ["bezier", "bezier", "bezier"]);
});

test("a command whose first read is stale right after another command runs again; nothing is done twice (seen live, 27.0)", async () => {
  const { run, a, state, plugin } = await setup({ settling: true });
  await run.place_clip({ item_id: a, time: 0 });
  const before = state.transactions.length;
  // straight after place_clip's transaction: set_param's first clip read throws, then works
  const v = await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", value: 110 });
  assert.equal(v.param.value, 110);
  assert.deepEqual(state.transactions.slice(before), ["MCP: set parameter"], "applied once");
  // an error after part of a call was done says so, so it isn't simply sent again
  await assert.rejects(
    plugin.runCommand(async () => {
      await plugin.commands.set_clip({ clips: ["V1.1"], name: "Hook" });
      throw new Error("The script object is no longer valid.");
    }, {}),
    (e: unknown) => {
      const err = plugin.toErr(e);
      assert.match(err.message, /no longer valid\. \(Premiere had already made 1 change for this call\)/);
      assert.match(err.hint ?? "", /Part of it was done/);
      return true;
    },
  );
});

test("markers read back right after they were added, while Premiere settles, are read again (seen live, 27.0)", async () => {
  const { run, state } = await setup({ settling: true });
  const before = state.transactions.length;
  const many = await run.add_marker({ times: [1, 2, 3], name: "Beat", color: "yellow" });
  assert.deepEqual(many, { added: 3, times: [1, 2, 3] });
  assert.deepEqual(state.transactions.slice(before), ["MCP: add 3 markers", "MCP: marker colours"], "each once");
  const one = await run.add_marker({ time: 5, name: "Hit", color: "red" });
  assert.deepEqual([one.name, one.time, one.color], ["Hit", 5, "red"]);
  const edited = await run.edit_marker({ marker: 3, name: "Drop" });
  assert.equal(edited.name, "Drop");
});

test("add_marker times: many markers in one undo step, coloured in one more (dozens of single adds jammed Premiere 27)", async () => {
  const { run, state } = await setup();
  const before = state.transactions.length;
  const r = await run.add_marker({ times: [0.5, 1, 1.5, 2], name: "Beat", color: "yellow" });
  assert.deepEqual(r, { added: 4, times: [0.5, 1, 1.5, 2] });
  assert.deepEqual(state.transactions.slice(before), ["MCP: add 4 markers", "MCP: marker colours"]);
  const listed = (await run.get_sequence({})).markers;
  assert.deepEqual(listed.map((m: any) => [m.name, m.time, m.color]), [["Beat", 0.5, "yellow"], ["Beat", 1, "yellow"], ["Beat", 1.5, "yellow"], ["Beat", 2, "yellow"]]);
  // one marker still works the old way
  const one = await run.add_marker({ time: 3, name: "Drop" });
  assert.equal(one.name, "Drop");
});

test("long retries once a change is made, and always in patient mode; a restart hint when Premiere keeps holding calls up", async () => {
  const { run, a, state, plugin } = await setup();
  await run.place_clip({ item_id: a, time: 0 });
  const keys = { clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 0, value: 100 }, { time: 2, value: 110 }] };
  const ws = { readyState: 1, send: () => {} };
  assert.equal(plugin.isPatient(), false);
  // quick mode, a LATER change refused ~24 s (2.4 s here, waits scaled by 0.1): the command has changed something,
  // so it waits it out rather than stop halfway (remove_silence stopped after 4 of 5 pieces with ~8 s of retries)
  let refusals = 10;
  state.refuse = (what: string) => what === "createAddKeyframeAction" && refusals-- > 0;
  const r = await run.set_param(keys);
  assert.deepEqual(r.param.keyframes, [0, 2]);
  assert.deepEqual(r.waited.on, ["add keyframes"]);
  assert.equal(r.waited.restart, undefined, "one held-up call is no pattern");
  // patient (Media Intelligence on): the FIRST change refused ~24 s is waited out too
  plugin.onMessage(ws, JSON.stringify({ type: "mode", patient: true }));
  assert.equal(plugin.isPatient(), true);
  refusals = 10;
  state.refuse = (what: string) => what === "createSetTimeVaryingAction" && refusals-- > 0;
  const r2 = await run.set_param(keys);
  assert.deepEqual(r2.waited.on, ["clear keyframes"]);
  // a third held-up call within 10 minutes: suggest restarting Premiere, once
  refusals = 10;
  state.refuse = (what: string) => what === "createAddKeyframeAction" && refusals-- > 0;
  const r3 = await run.set_param(keys);
  assert.match(r3.waited.restart ?? "", /restarts Premiere.*22 of 24.*7 of 24/);
  refusals = 10;
  const r4 = await run.set_param(keys);
  assert.equal(r4.waited.restart, undefined, "said once in 10 minutes");
  state.refuse = undefined;
  const quick = await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", value: 100 });
  assert.equal(quick.waited, undefined, "no note on a quick call");
  // refused for good: the error says how long Premiere refused, and where to look
  state.refuse = (what: string) => what === "createAddKeyframeAction";
  await rejects(run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 0, value: 100 }] }), "PR_ERROR", /refused changes for .* s \(add keyframes\).*Media Intelligence.*retry in a minute/);
  state.refuse = undefined;
  plugin.onMessage(ws, JSON.stringify({ type: "mode", patient: false }));
  assert.equal(plugin.isPatient(), false);
});

test("changes wait in the queue until Premiere accepts them (checked without changing anything), then run whole; reads never wait", async () => {
  const { run, a, state, plugin } = await setup();
  await run.place_clip({ item_id: a, time: 0 });
  const replies: Array<{ id: number; type: string; error?: { code: string; message: string }; result?: any }> = [];
  const ws = { readyState: 1, send: (t: string) => replies.push(JSON.parse(t)) };
  const reply = async (id: number) => {
    for (let i = 0; i < 1000 && !replies.some((r) => r.id === id); i++) await new Promise((r) => setTimeout(r, 10));
    return replies.find((r) => r.id === id)!;
  };
  plugin.onMessage(ws, JSON.stringify({ type: "mode", patient: true }));
  // Premiere refuses every action for 2.5 s (Media Intelligence analysing): the command waits, then all of it runs
  const until = Date.now() + 2500;
  state.refuse = () => Date.now() < until;
  const before = state.transactions.length;
  const kf = { clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 0, value: 100 }, { time: 2, value: 110 }] };
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 1, cmd: "set_param", args: kf, changes: true }));
  const r1 = await reply(1);
  assert.equal(r1.type, "result", JSON.stringify(r1.error));
  assert.deepEqual(state.transactions.slice(before), ["MCP: clear keyframes", "MCP: add keyframes", "MCP: keyframe interpolation"], "all three changes, after the wait");
  assert.deepEqual(r1.result.waited.on, ["Premiere busy (before starting)"]);
  // refused for good, quick mode: BUSY, and nothing was changed
  plugin.onMessage(ws, JSON.stringify({ type: "mode", patient: false }));
  state.refuse = () => true;
  const before2 = state.transactions.length;
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 2, cmd: "set_param", args: kf, changes: true }));
  const r2 = await reply(2);
  assert.equal(r2.error?.code, "BUSY");
  assert.match(r2.error?.message ?? "", /nothing was changed/);
  assert.equal(state.transactions.length, before2);
  // a craft's step (patient) waits like patient mode, though the mode is quick: a 2.5 s refusal (25 s in Premiere)
  const until2 = Date.now() + 2500;
  state.refuse = () => Date.now() < until2;
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 4, cmd: "set_param", args: kf, changes: true, patient: true }));
  const r4 = await reply(4);
  assert.equal(r4.type, "result", JSON.stringify(r4.error));
  state.refuse = () => true;
  // a read runs at once, refusals or not
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 3, cmd: "get_sequence", args: {} }));
  assert.equal((await reply(3)).type, "result");
  state.refuse = undefined;
});

test("a command the server cancelled while it runs stops at its next wait, freeing the queue (timeouts used to pile up)", async () => {
  const { run, a, state, plugin } = await setup();
  await run.place_clip({ item_id: a, time: 0 });
  // Premiere refuses keyframes for good: set_param would retry for many seconds and hold every later call
  state.refuse = (what: string) => what === "createAddKeyframeAction";
  const replies: Array<{ id: number; type: string; error?: { code: string; message: string }; result?: unknown }> = [];
  const ws = { readyState: 1, send: (t: string) => replies.push(JSON.parse(t)) };
  const kf = { clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 0, value: 100 }, { time: 1, value: 110 }] };
  const started = Date.now();
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 1, cmd: "set_param", args: kf }));
  plugin.onMessage(ws, JSON.stringify({ type: "call", id: 2, cmd: "get_sequence", args: {} }));
  await new Promise((r) => setTimeout(r, 300));
  plugin.onMessage(ws, JSON.stringify({ type: "cancel", id: 1 }));
  while (replies.length < 2 && Date.now() - started < 10_000) await new Promise((r) => setTimeout(r, 20));
  state.refuse = undefined;
  assert.equal(replies[0]?.id, 1);
  assert.equal(replies[0].error?.code, "TIMEOUT");
  assert.match(replies[0].error?.message ?? "", /Stopped/);
  assert.equal(replies[1]?.type, "result", "the next call runs");
  assert.ok(Date.now() - started < 1500, `stopped in ${Date.now() - started} ms`);
});

test("place_clip with a range into an empty span leaves the item's in/out alone: placed after the end, trimmed, moved (in/out stalled Premiere 4-30 s)", async () => {
  const { run, a, b, state } = await setup();
  await run.place_clip({ item_id: b, time: 0 });
  const before = state.transactions.length;
  const r = await run.place_clip({ item_id: a, time: 10, in: 2.5, out: 4 });
  assert.deepEqual(state.transactions.slice(before), ["MCP: place clip", "MCP: trim to range", "MCP: move into place"]);
  assert.deepEqual(r.placed, ["V1.2", "A1.2"]);
  assert.deepEqual(clipsOf(r, "V1").map((c: any) => [c.id, c.start, c.end, c.in, c.out]), [["V1.2", 10, 11.5, 2.5, 4]], "only the placed clip");
  assert.deepEqual((await trackNow(run, "V1")).map((c: any) => [c.id, c.start, c.end, c.in, c.out]), [["V1.1", 0, 10, 0, 10], ["V1.2", 10, 11.5, 2.5, 4]]);
  assert.deepEqual((await trackNow(run, "A1")).map((c: any) => [c.start, c.end, c.in, c.out]), [[0, 10, 0, 10], [10, 11.5, 2.5, 4]]);
  // pieces back to back, as remove_silence lays them
  const r2 = await run.place_clip({ item_id: a, time: 11.5, in: 6, out: 7.2 });
  assert.deepEqual((await trackNow(run, "V1")).map((c: any) => [c.start, c.end, c.in, c.out]).slice(1), [[10, 11.5, 2.5, 4], [11.5, 12.7, 6, 7.2]]);
  // the item's own marks never changed
  assert.ok(!state.transactions.some((t) => /source in\/out/.test(t)));
  // a span with a clip in it still overwrites, through the item's in/out
  const r3 = await run.place_clip({ item_id: a, time: 5, in: 0, out: 1 });
  assert.equal(state.transactions.at(-3), "MCP: source in/out");
  assert.deepEqual((await trackNow(run, "V1")).find((c: any) => c.start === 5)?.end, 6);
});

test("place_clip says when it could not put the item's source in/out back, and how to (seen live, 27.0)", async () => {
  const { run, a, b, state } = await setup();
  // over a clip already there: the item's in/out path (an empty span takes the trim path, which leaves them alone)
  await run.place_clip({ item_id: b, time: 0 });
  let sets = 0;
  // the range is set and the clip placed; putting the marks back is refused for good
  state.refuse = (what: string) => what === "createSetInOutPointsAction" && ++sets > 1;
  await assert.rejects(run.place_clip({ item_id: a, time: 0, in: 2, out: 4 }), (e: { code: string; message: string; hint: string }) => {
    assert.match(e.message, /could not put back a\.mp4's source in\/out \(it had 0-10 s\)/);
    assert.match(e.message, /Premiere had already made 2 changes/);
    assert.match(e.hint, /edit_media.*"in":0,"out":10/);
    return true;
  });
  state.refuse = undefined;
});
