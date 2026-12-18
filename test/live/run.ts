// Live tests: what test/fake-ppro.ts models, checked against real Premiere through the built server and the loaded
// plugin. Not part of npm test (CI has no Premiere): run before a release and after changes to plugin-src/.
//
//   npm run build && node test/live/run.ts --yes
//
// Needs Premiere with the Pre Motion panel open and connected, ffmpeg, and macOS for the spoken take (say); the
// checks that need speech are skipped elsewhere. It makes a throwaway project in a temp folder (your open project
// stays open, untouched) and closes it without saving at the end. Each check prints ✔ / ✖; the exit code is 1 when
// any failed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startClient, type ScriptClient, type ToolResult } from "../../scripts/client.ts";
import { decodePng } from "../../src/png.ts";
import { capPx } from "../../src/titles.ts";

if (!process.argv.includes("--yes")) {
  console.log("Runs edits in real Premiere, in a throwaway project it creates and then closes without saving.\nRun again with --yes to go ahead.");
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), "pre-motion-live-"));
const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
function check(name: string, ok: boolean, detail?: unknown): boolean {
  const d = detail === undefined ? undefined : typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 400);
  results.push({ name, ok, detail: d });
  console.log(`${ok ? "✔" : "✖"} ${name}${!ok && d ? `\n    ${d}` : ""}`);
  return ok;
}
const skip = (name: string, why: string) => console.log(`- ${name} (skipped: ${why})`);

// ---------------------------------------------------------------- media, made here with known content

const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  console.log("ffmpeg is needed (brew install ffmpeg).");
  process.exit(2);
}
const media = {
  interview: join(dir, "interview.mp4"),
  broll: join(dir, "broll.mp4"),
  music: join(dir, "pulse120.wav"),
  still: join(dir, "still.jpg"),
  talk: join(dir, "talk.mp4"),
};
ff(["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=12", "-f", "lavfi", "-i", "sine=frequency=440:duration=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", media.interview]);
ff(["-f", "lavfi", "-i", "mandelbrot=size=1920x1080:rate=30", "-f", "lavfi", "-i", "sine=frequency=660:duration=8", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", media.broll]);
ff(["-f", "lavfi", "-i", "aevalsrc=0.8*sin(2*PI*55*t)*exp(-mod(t\\,0.5)*25)+0.15*sin(2*PI*2500*t)*exp(-mod(t-0.25\\,0.5)*60)*gte(t\\,0.25):d=30:s=48000", "-ac", "2", media.music]);
// a detailed still: a slow push on a smooth gradient changes too little for the export check to see it move
ff(["-f", "lavfi", "-i", "testsrc2=size=1920x1080:duration=1", "-frames:v", "1", media.still]);
let speech = false;
if (process.platform === "darwin") {
  const aiff = join(dir, "speech.aiff");
  execFileSync("say", ["-o", aiff, "Welcome to the edit. [[slnc 1800]] Today we are going to [[slnc 1300]] cut out every pause. [[slnc 2000]] It should feel tight and fast. [[slnc 1500]] Thanks for watching."]);
  const d = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", aiff]).toString().trim();
  ff(["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-i", aiff, "-t", d, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", media.talk]);
  speech = true;
}

// ---------------------------------------------------------------- the server, connected to Premiere

const c: ScriptClient = await startClient({ PRE_MOTION_ALLOWED_DIRS: [dir, "/Applications", process.env.HOME ?? ""].join(":"), PRE_MOTION_CONNECT_WAIT_MS: "10000" });
const call = async (tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> => c.call(tool, args);
const ok = (r: ToolResult) => !r.isError && !r.value?.error;

const start = await call("get_project", { depth: 0 });
// no project open is fine (the tests make their own); only a missing connection stops them
if (!ok(start) && start.value?.error?.code !== "NOT_FOUND") {
  console.log(`Premiere is not connected: ${JSON.stringify(start.value).slice(0, 300)}`);
  await c.close();
  process.exit(2);
}
console.log(ok(start) ? `Premiere ${start.value.premiere}; your project: ${start.value.name} (left open, untouched)\n` : "No project open in Premiere.\n");
check("the plugin is the build the server expects", !start.warning, start.warning);

const project = join(dir, "live.prproj");
let opened = false;
try {
  check("new_project", ok(await call("new_project", { path: project })));
  opened = true;
  const imp = await call("import_media", { paths: [media.interview, media.broll, media.music, media.still, ...(speech ? [media.talk] : [])] });
  check("import_media", ok(imp) && imp.value.items.length === (speech ? 5 : 4), imp.value);
  const id = Object.fromEntries(imp.value.items.map((i: { name: string; id: string }) => [i.name.replace(/\..*$/, ""), i.id])) as Record<string, string>;
  // each item's own source in/out as imported (a still comes with Premiere's 5 s window), to compare at the end
  const marks0: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(id)) marks0[name] = (await call("get_item", { item_id: item })).value.in_out ?? null;

  // ------------------------------------------------ review_edit finds planted faults; previews; batch
  await call("create_sequence", { name: "Live review", width: 1920, height: 1080, fps: 30 });
  await call("place_clip", { item_id: id.interview, time: 0, in: 0, out: 4 });
  await call("place_clip", { item_id: id.interview, time: 4, in: 6.5, out: 10 });
  await call("place_clip", { item_id: id.still, time: 7.5 });
  await call("place_clip", { item_id: id.broll, time: 12.5, in: 0, out: 4 });
  await call("place_clip", { item_id: id.pulse120, time: 0, audio_track: "A2" });
  const rev = await call("review_edit");
  const rules = (rev.value.issues ?? []).map((i: { rule: string }) => i.rule);
  for (const r of ["music_not_ducked", "jump_cut", "frozen_still", "black", "no_fade_out"]) check(`review_edit finds ${r}`, rules.includes(r), rules);
  const prev = await call("preview_frame", { times: [1, 5, 9, 13, 15, 20], width: 320 });
  check("preview_frame: six times, one tiled image", ok(prev) && prev.images.length === 1 && prev.value.sheet?.cols === 3, prev.value);
  const refused = await call("batch", { steps: [{ tool: "set_clip", args: { clips: ["V1.1"], name: "x" } }, { tool: "set_clip", args: { clips: ["not a clip"] } }] });
  const named = await call("get_sequence", { tracks: ["V1"] });
  check("batch: a bad step means nothing ran", refused.isError && named.value.tracks[0].clips[0].name !== "x", refused.value);
  const regress = await call("batch", {
    steps: [
      { tool: "set_clip", args: { clips: ["A2.1"], end: 16 } },
      { tool: "set_param", args: { clip: "A2.1", effect: "Volume", param: "Level", keyframes: [{ time: 0, value: -15 }, { time: 14, value: -15 }, { time: 16, value: -60 }] } },
    ],
  });
  const eases = (await call("edit_keyframes", { clip: "A2.1", effect: "Volume", param: "Level" })).value.keyframes?.map((k: { ease: string }) => k.ease);
  check("keyframes straight after a trim of the same clip apply whole (eased)", ok(regress) && regress.value.done === 2 && eases?.every((e: string) => e === "bezier"), { regress: regress.value.failed, eases });
  const many = await call("add_marker", { times: Array.from({ length: 30 }, (_, i) => 20 + i * 0.5), name: "Many" });
  check("add_marker times: 30 markers in one step", ok(many) && many.value.added === 30, many.value);

  // ------------------------------------------------ the editing crafts, vertical
  await call("create_sequence", { name: "Live crafts", width: 1080, height: 1920, fps: 30 });
  let takeEnd = 0;
  if (speech) {
    await call("place_clip", { item_id: id.talk, time: 0 });
    const tr = await call("transcribe", { action: "transcribe", item_id: id.talk, language: "en-us" });
    check("transcribe: Speech to Text gives the take's words", ok(tr) && tr.value.words?.length > 10, tr.value);
    const rs = await call("remove_silence", { clip: "V1.1" });
    takeEnd = rs.value.end;
    check("remove_silence: pieces back to back, the pauses gone", ok(rs) && rs.value.pieces >= 4 && rs.value.removed > 4, rs.value);
  } else {
    skip("remove_silence", "needs macOS say for a spoken take");
    await call("place_clip", { item_id: id.interview, time: 0, in: 0, out: 6 });
    takeEnd = 6;
  }
  await call("place_clip", { item_id: id.pulse120, time: 0, audio_track: "A2" });
  const bm = await call("beat_markers", { clip: "A2.1", every: 2 });
  check("beat_markers: 120 BPM, markers added", ok(bm) && Math.abs(bm.value.bpm - 120) < 2 && bm.value.markers === "Beat", bm.value);
  const seqNow = (await call("get_sequence", { tracks: ["V1"] })).value.tracks[0].clips;
  const n = seqNow.length;
  let t = takeEnd;
  for (const [item, range] of [[id.broll, [0, 2.3]], [id.interview, [2, 4.5]]] as const) {
    const p = await call("place_clip", { item_id: item, time: t, in: range[0], out: range[1] });
    t = Math.max(...p.value.tracks[0].clips.map((x: { end: number }) => x.end));
  }
  await call("place_clip", { item_id: id.still, time: t });
  const shots = [`V1.${n + 1}`, `V1.${n + 2}`, `V1.${n + 3}`];
  const cut = await call("cut_to_beat", { clips: shots, start: takeEnd, overwrite: true });
  const marks = ((await call("get_sequence", { tracks: [] })).value.markers ?? []).filter((m: { name: string }) => m.name === "Beat").map((m: { time: number }) => m.time);
  const placed = (await call("get_sequence", { tracks: ["V1"] })).value.tracks[0].clips.slice(n, n + 2);
  const onBeat = placed.every((x: { end: number }) => marks.some((b: number) => Math.abs(b - x.end) <= 1 / 30 + 0.002));
  check("cut_to_beat: cuts land on Beat markers (within a frame)", ok(cut) && onBeat, { cut: cut.value, ends: placed.map((x: { end: number }) => x.end) });
  const rf = await call("reframe");
  check("reframe: 1080p fills 1080x1920 at 177.78%", ok(rf) && rf.value.clips.every((x: { scale: number }) => x.scale === 177.78), rf.value);
  const push = await call("animate", { clips: [shots[2]], move: "push_in" });
  const keys = (await call("get_clip", { clip: shots[2], effect: "Motion" })).value.effects?.[0]?.params?.find((x: { name: string }) => x.name === "Scale")?.keyframes;
  check("animate push_in on the still: Scale keyed over the clip", ok(push) && keys?.length === 2, { push: push.value, keys });
  await call("set_clip", { clips: ["A2.1"], end: cut.value.end });
  const dk = await call("duck_music");
  check("duck_music", ok(dk) && dk.value.music?.[0]?.keyframes >= 3, dk.value);
  const rev2 = await call("review_edit");
  const left = (rev2.value.issues ?? []).filter((i: { severity: string; rule: string }) => i.severity === "warning" && i.rule !== "jump_cut");
  check("review_edit after the crafts: no warnings but the jump cuts between pieces", ok(rev2) && left.length === 0, left);

  // ------------------------------------------------ export, check, deliver
  const preset = (await call("find_presets", { kind: "export", query: "h264 match source high", limit: 5 })).value.presets?.find((p: { format: string }) => p.format === "H264");
  if (check("find_presets finds the newest Media Encoder's H264 presets", !!preset, preset)) {
    const ex = await call("export_sequence", { output: join(dir, "live.mp4"), preset: preset.path, deliver: true });
    check("export_sequence: delivered at -14 LUFS, no issues", ok(ex) && Math.abs(ex.value.check?.loudness_lufs + 14) <= 1 && ex.value.check?.issues.length === 0, ex.value.check ?? ex.value);
  }

  // ------------------------------------------------ titles
  // Text through FCP XML (native text graphics): measured on rendered frames, yellow on black
  await call("create_sequence", { name: "Live titles", width: 1080, height: 1920, fps: 30 });
  const yellow = (png: string) => {
    const px = decodePng(Buffer.from(png, "base64"));
    let [x0, y0, x1, y1] = [1e9, 1e9, -1, -1];
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
      const k = (y * px.width + x) * 3;
      if (px.rgb[k] > 180 && px.rgb[k + 1] > 140 && px.rgb[k + 2] < 90) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
    return x1 < 0 ? null : { cx: (x0 + x1) / 2, y1, h: y1 - y0 + 1, w: px.width, hgt: px.height };
  };
  const tl = await call("titles", { lines: [{ text: "HELLO", start: 0, end: 2 }], size: 12, color: [1, 0.85, 0] });
  const tf = await call("preview_frame", { times: [1], width: 1080 });
  const tb = tf.images[0] ? yellow(tf.images[0]) : null;
  const cap = capPx(12, { width: 1080, height: 1920, fps: 30 });
  check(
    "titles: the text renders centred, at about the size asked, around the middle",
    ok(tl) && !!tb && Math.abs(tb.cx - 540) < 30 && Math.abs(tb.h - cap) < cap * 0.3 && tb.y1 > 900 && tb.y1 < 1150,
    { titles: tl.value, box: tb, cap },
  );
  if (speech) {
    await call("place_clip", { item_id: id.talk, time: 0, video_track: "V1", audio_track: "A1" });
    const bc = await call("titles", { from_clip: "V1.1", color: [1, 0.85, 0] });
    const at = bc.value.first?.[0] ? (bc.value.first[0].start + bc.value.first[0].end) / 2 : 1;
    const bf = await call("preview_frame", { times: [at], width: 1080 });
    const bb = bf.images[0] ? yellow(bf.images[0]) : null;
    check("titles from_clip: captions burned in low on the frame, above vertical apps' UI", ok(bc) && bc.value.count >= 3 && !!bb && bb.y1 > 1150 && bb.y1 < 0.8 * 1920, { titles: bc.value, box: bb });
  } else skip("titles from_clip", "needs macOS say for a spoken take");
  const mogrt = (await call("find_presets", { kind: "mogrt", query: "basic title", limit: 1 })).value.presets?.[0];
  if (mogrt) {
    const ins = await call("insert_mogrt", { path: mogrt.path, time: 1, video_track: "V2" });
    const text = await call("set_param", { clip: ins.value.placed?.[0] ?? "V2.1", effect: "Text", param: "Source Text", value: "Hello" });
    check("a Premiere title's text: UNSUPPORTED, saying why", text.value?.error?.code === "UNSUPPORTED" && /27/.test(text.value.error.message), text.value);
  } else skip("title text", "no Basic Title .mogrt found");

  // ------------------------------------------------ nothing left behind on the media
  const marksLeft = [];
  for (const [name, item] of Object.entries(id)) {
    const now = (await call("get_item", { item_id: item })).value.in_out ?? null;
    if (JSON.stringify(now) !== JSON.stringify(marks0[name])) marksLeft.push({ name, was: marks0[name], now });
  }
  check("every item's own source in/out is as imported (place_clip put them back)", marksLeft.length === 0, marksLeft);
} catch (e) {
  check("ran to the end", false, String(e));
} finally {
  if (opened) {
    const closed = await call("close_project", { path: project, discard: true });
    check("the throwaway project closed without saving", ok(closed), closed.value);
  }
  await c.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.name).join("; ")}` : ""}.`);
console.log(`Media and exports: ${dir}`);
process.exit(failed.length ? 1 : 0);
