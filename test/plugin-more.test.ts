// The commands that cover the rest of Premiere's UXP API: media, transcripts, metadata, projects and sequences as
// wholes, selection, scene detection, encoding, interchange, Source Monitor, properties, settings, events.
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPlugin } from "./plugin-harness.ts";

async function setup() {
  const h = loadPlugin();
  const run = h.plugin.commands;
  const imp = await run.import_media({ paths: ["/media/a.mp4", "/media/b.mp4", "/media/music.wav"] });
  const [a, b, music] = imp.items.map((i: { id: string }) => i.id);
  const seq = await run.create_sequence({ name: "Edit" });
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  await run.place_clip({ item_id: b, time: 10, video_track: "V1", audio_track: "A1" });
  return { ...h, run, a, b, music, seq };
}

async function rejects(p: Promise<unknown>, code: string, re?: RegExp) {
  await assert.rejects(p, (e: { code: string; message: string; hint?: string }) => {
    assert.equal(e.code, code, e.message);
    if (re) assert.match(`${e.message} ${e.hint ?? ""}`, re);
    return true;
  });
}

test("get_item and edit_media: interpretation, proxy, relink, LUT, in/out, offline, subclip", async () => {
  const { run, a, project } = await setup();
  const item = await run.get_item({ item_id: a });
  assert.deepEqual([item.kind, item.path, item.bin, item.interpretation.fps, item.interpretation.alpha_usage], ["clip", "/media/a.mp4", "root", 24, 1]);
  const r = await run.edit_media({ item_id: a, fps: 25, pixel_aspect: [1, 1], alpha_usage: 2, field_type: 2, proxy: "/media/a_proxy.mov", input_lut: "lut-1", in: 1, out: 4 });
  assert.deepEqual(r.done, ["proxy attached", "interpreted", "frame rate", "pixel aspect", "input LUT", "in/out"]);
  assert.deepEqual([r.item.interpretation.fps, r.item.interpretation.alpha_usage, r.item.interpretation.field_type, r.item.proxy, r.item.input_lut, r.item.in_out], [25, 2, 2, "/media/a_proxy.mov", "lut-1", [1, 4]]);
  const sub = await run.edit_media({ item_id: a, subclip: { name: "Hook", start: 2, end: 5 } });
  assert.deepEqual([sub.subclip.name, sub.subclip.duration], ["Hook", 3]);
  assert.ok(project.root.items.some((i) => i.name === "Hook"));
  const relinked = await run.edit_media({ item_id: a, relink: "/media/a_v2.mp4", offline: true });
  assert.deepEqual([relinked.item.path, relinked.item.offline], ["/media/a_v2.mp4", true]);
  const seqItem = (await run.get_project({ depth: 1 })).items.find((i: any) => i.kind === "sequence").id;
  await rejects(run.edit_media({ item_id: seqItem, fps: 30 }), "BAD_ARGS", /sequence/);
  const meta = await run.get_item({ item_id: a, metadata: true });
  assert.equal(meta.xmp, "<x:xmpmeta/>");
});

test("transcribe: languages, transcribe, words with timeline times, import", async () => {
  const { run, a } = await setup();
  const langs = await run.transcribe({ action: "languages" });
  assert.deepEqual(langs.languages[0], { code: "en-us", name: "English", installed: true });
  await rejects(run.transcribe({ action: "get", item_id: a }), "NOT_FOUND", /transcribe first/);
  await rejects(run.transcribe({ action: "transcribe", item_id: a, language: "fr-fr" }), "NOT_FOUND", /not installed/);
  // No language: the options argument is left out (Premiere rejects an explicit undefined; the fake does too).
  const t = await run.transcribe({ action: "transcribe", item_id: a, clip: "V1.1" });
  assert.equal(t.text, "Hello there.");
  assert.deepEqual(t.words[1], { text: "there.", start: 1, end: 1.9, timeline: [1, 1.9], eos: true });
  // On a clip starting later with a trimmed in point, timeline times shift.
  await run.set_clip({ clips: ["V1.2"], in: 0.5 });
  const t2 = await run.transcribe({ action: "get", item_id: a, clip: "V1.1" });
  assert.deepEqual(t2.words[0].timeline, [0.5, 0.9]);
  const raw = await run.transcribe({ action: "get", item_id: a, raw: true });
  assert.match(raw.json, /Hello/);
  await rejects(run.transcribe({ action: "import", item_id: a, json: raw.json }), "PR_ERROR", /kept none/);
});

test("metadata: XMP and project metadata round trip, fields, cache, C2PA", async () => {
  const { run, a } = await setup();
  assert.deepEqual(await run.metadata({ action: "set_xmp", item_id: a, value: "<x:xmpmeta>new</x:xmpmeta>" }), { xmp: "<x:xmpmeta>new</x:xmpmeta>" });
  assert.deepEqual(await run.metadata({ action: "set_project", item_id: a, value: "<pm>v</pm>", fields: ["Description"] }), { metadata: "<pm>v</pm>" });
  assert.deepEqual(await run.metadata({ action: "add_field", name: "Shot", type: "text" }), { added: "Shot" });
  assert.deepEqual(await run.metadata({ action: "purge_cache" }), { purged: true });
  const c2pa = await run.metadata({ action: "c2pa", path: "/media/a.mp4" });
  assert.deepEqual(c2pa, { location: "embedded", manifest: { claim_generator: "test", file: "/media/a.mp4" } });
});

test("projects: new, import sequences and AE comps, close only with save or discard", async () => {
  const { run, current } = await setup();
  const seqs = await run.import_from({ kind: "sequences", path: "/other.prproj", names: ["abc"] });
  assert.deepEqual(seqs.sequences.map((s: any) => s.name), ["Imported abc"]);
  const all = await run.import_from({ kind: "sequences", path: "/other.prproj" });
  assert.equal(all.sequences.length, 1, "no ids: the optional argument is left out, not passed undefined");
  const comps = await run.import_from({ kind: "ae_comps", path: "/fx.aep", names: ["Title", "Outro"] });
  assert.deepEqual(comps.items.map((i: any) => i.name), ["Title", "Outro"]);
  const made = await run.new_project({ path: "/projects/New.prproj" });
  assert.deepEqual(made, { name: "New.prproj", path: "/projects/New.prproj" });
  const closed = await run.close_project({ save: true });
  assert.deepEqual(closed, { closed: "New.prproj", saved: true });
  assert.equal(current()!.closed, true);
});

test("sequences: duplicate, subsequence, settings, zero point, close", async () => {
  const { run, seq } = await setup();
  const copy = await run.duplicate_sequence({ name: "Edit v2" });
  assert.equal(copy.name, "Edit v2");
  assert.equal(copy.duration, 20);
  const sub = await run.subsequence({ sequence_id: seq.id, from: 5, to: 12, name: "Middle" });
  assert.deepEqual([sub.name, sub.duration], ["Middle", 7]);
  const back = await run.get_sequence({ sequence_id: seq.id });
  assert.equal(back.in_out, undefined, "the sequence keeps its own (unset) in/out");
  const set = await run.set_sequence({ sequence_id: seq.id, audio_sample_rate: 44100, field: "upper_first", max_render_quality: true, zero_point: 3600, editing_mode: "ProRes" });
  assert.equal(set.name, "Edit");
  const g = await run.get_sequence({ sequence_id: seq.id, settings: true });
  assert.deepEqual(
    [g.settings.audio_sample_rate, g.settings.field, g.settings.max_render_quality, g.settings.zero_point, g.settings.editing_mode, g.settings.audio_channel_type],
    [44100, "upper_first", true, 3600, "ProRes", "stereo"],
  );
  assert.equal((await run.set_sequence({ sequence_id: seq.id, close: true })).closed, true);
});

test("selection and scene edit detection", async () => {
  const { run, scenes, panelSelection, project } = await setup();
  const sel = await run.selection({ select: ["V1.2", "A1.1"] });
  assert.deepEqual(sel.clips.sort(), ["A1.1", "V1.2"]);
  panelSelection.push(project.root.items[0]);
  assert.deepEqual((await run.selection({})).project_items, [{ id: project.root.items[0].getId(), name: "a.mp4" }]);
  assert.deepEqual((await run.selection({ clear: true })).clips, []);
  const d = await run.detect_scenes({ clips: ["V1.1", "V1.2"], action: "markers" });
  assert.equal(d.started, "markers");
  assert.deepEqual(scenes, [{ op: "CreateMarker", n: 2 }]);
});

test("keyframes: list with values and interpolation, delete one, a range, re-ease, delete all", async () => {
  const { run } = await setup();
  await run.set_param({ clip: "V1.1", effect: "Motion", param: "Scale", keyframes: [{ time: 0, value: 100 }, { time: 1, value: 110 }, { time: 2, value: 120, ease: "hold" }, { time: 3, value: 130 }] });
  const list = await run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale" });
  assert.deepEqual(list.keyframes.map((k: any) => [k.time, k.value, k.ease]), [[0, 100, "bezier"], [1, 110, "bezier"], [2, 120, "hold"], [3, 130, "bezier"]]);
  const one = await run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale", delete: [1] });
  assert.deepEqual(one.keyframes.map((k: any) => k.time), [0, 2, 3]);
  const eased = await run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale", ease: "linear", times: [2] });
  assert.equal(eased.keyframes[1].ease, "linear");
  const range = await run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale", from: 1.5, to: 3 });
  assert.deepEqual(range.keyframes.map((k: any) => k.time), [0]);
  await rejects(run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale", delete: [7] }), "NOT_FOUND", /No keyframe at 7/);
  const all = await run.edit_keyframes({ clip: "V1.1", effect: "Motion", param: "Scale", delete: "all" });
  assert.deepEqual(all.keyframes, []);
});

test("apply_effect at an index; mogrt from a Creative Cloud Library", async () => {
  const { run } = await setup();
  const fx = await run.apply_effect({ clips: ["V1.1"], effect: "Gaussian Blur", index: 1 });
  assert.deepEqual(fx.clips[0].effects, ["0 Opacity", "1 Gaussian Blur", "2 Motion"]);
  const m = await run.insert_mogrt({ library: "Brand", element: "Lower Third", time: 2, video_track: "V3", audio_track: "A1" });
  assert.deepEqual(m.placed, ["V3.1"]);
});

test("encode, export_timeline, source monitor", async () => {
  const { run, a, encoded, source } = await setup();
  assert.deepEqual(await run.encode({ path: "/media/a.mp4", output: "/out/a.mp4", preset: "/p/h264.epr", start: true }), { queued: "/out/a.mp4", started: true });
  await run.encode({ item_id: a, output: "/out/a2.mp4", preset: "/p/h264.epr" });
  assert.deepEqual(encoded, ["/media/a.mp4 -> /out/a.mp4", "a.mp4 -> /out/a2.mp4"]);
  const dir = mkdtempSync(join(tmpdir(), "prm-xml-"));
  for (const format of ["aaf", "fcpxml", "otio"]) {
    const out = join(dir, "cut." + format);
    const r = await run.export_timeline({ format, output: out, ...(format === "aaf" ? { aaf: { embed_audio: true, handle_frames: 12, audio_format: "wav" } } : {}) });
    assert.equal(r.format, format);
    assert.ok(existsSync(out));
  }
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "cut.aaf"), "utf8")), { EmbedAudio: true, HandleFrames: 12, AudioFileFormat: 1 });
  const sm = await run.source_monitor({ open_item: a, position: 3.5, play: 1 });
  assert.deepEqual(sm, { item: { id: a, name: "a.mp4" }, position: 3.5 });
  assert.equal(source.speed, 1);
  assert.equal((await run.source_monitor({ close: "all" })).item, null);
});

test("properties on project and sequence; app settings; events", async () => {
  const { run, seq, emit, listeners } = await setup();
  const p = await run.properties({ set: { client: "Café Co", version: 3 }, get: ["missing"] });
  assert.deepEqual(p.values, { missing: null, client: "Café Co", version: "3" });
  const s = await run.properties({ owner: "sequence", sequence_id: seq.id, set: { approved: true } });
  assert.deepEqual(s.values, { approved: "true" });
  assert.deepEqual((await run.properties({ clear: ["client"] })).values, { client: null });
  const settings = await run.app_settings({ preferences: { show_quickstart_dialog: false }, scratch_disks: { auto_save: "my_documents" }, ingest: true });
  assert.deepEqual([settings.preferences.show_quickstart_dialog, settings.scratch_disks.auto_save, settings.ingest, settings.after_effects, settings.graphics_white_nits], ["false", "docs", true, true, 203]);
  // start / read: collecting doesn't block other commands.
  const w = await run.watch_events({ action: "start", events: ["render"] });
  await run.get_project({ depth: 0 });
  emit("rComplete", { path: "/out/b.mp4" });
  const got = await run.watch_events({ action: "read", watch_id: w.watch_id });
  assert.deepEqual(got.events.map((e: any) => e.event), ["encoder.render_complete"]);
  await rejects(run.watch_events({ action: "read", watch_id: w.watch_id }), "NOT_FOUND");
  const watching = run.watch_events({ events: ["render", "project"], seconds: 1 });
  await new Promise((r) => setTimeout(r, 100));
  emit("rProgress", { progress: 0.5, path: "/out/a.mp4" });
  emit("pDirty", { name: "Test.prproj" });
  const ev = await watching;
  assert.deepEqual(ev.events.map((e: any) => [e.event, e.progress ?? e.name]), [["encoder.render_progress", 0.5], ["project.dirty", "Test.prproj"]]);
  assert.ok([...listeners.values()].every((l) => l.length === 0), "listeners are removed afterwards");
});

test("the rest: search bins, media path search, open without dialogs, XMP on export, alignment, web links, VR, time display, growing media", async () => {
  const { run, a, xmp, project } = await setup();
  const smart = await run.create_bin({ name: "All MP4", query: "mp4" });
  assert.equal(smart.kind, "bin");
  assert.equal(project.root.items.find((i) => i.name === "All MP4")!.query, "mp4");
  const found = await run.get_project({ media_path: "B.MP4" });
  assert.deepEqual(found.matches.map((m: any) => m.name), ["b.mp4"]);
  assert.deepEqual(await run.open_project({ path: "/projects/Other.prproj" }), { name: "Other.prproj", path: "/projects/Other.prproj" }, "dialogs off by default");
  const out = join(mkdtempSync(join(tmpdir(), "prm-xmp-")), "cut.mp4");
  await run.export_sequence({ output: out, preset: "/p/H264.epr", xmp: "sidecar" });
  assert.deepEqual(xmp, { embedded: false, sidecar: true });
  const tr = await run.transition({ clips: ["V1.1"], at: "end", alignment: 0.5, duration: 0.5 });
  assert.equal(tr.tracks[0].transitions, 1);
  const web = await run.add_marker({ time: 1, type: "weblink", name: "Shop", duration: 0 });
  assert.deepEqual([web.type, web.url, web.target], ["weblink", "https://example.com", "_blank"]);
  const vr = await run.edit_media({ item_id: a, vr: { layout: 1, horizontal_view: 360, vertical_view: 180 } });
  assert.deepEqual(vr.item.interpretation.vr, { layout: 1, conform: 0, horizontal_view: 360, vertical_view: 180 });
  await run.set_sequence({ timecode: "frames", audio_time: "milliseconds", preview_size: [1280, 720] });
  const g = await run.get_sequence({ settings: true });
  assert.deepEqual([g.settings.timecode, g.settings.audio_time, g.settings.preview_size, g.settings.object_mask, g.settings.effects_analyzed], ["frames", "milliseconds", [1280, 720], false, true]);
  await run.app_settings({ pause_growing: true });
  assert.equal(project.growingPaused, true);
});
