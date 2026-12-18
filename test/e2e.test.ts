// End to end without Premiere: the built server (dist/index.js) over stdio with a real MCP client, and the
// real plugin (plugin/js/main.js, in a vm with the fake Premiere) connected to it over a real WebSocket.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { decodePng } from "../src/png.ts";
import { loadPlugin } from "./plugin-harness.ts";

const EXPECTED_TOOLS = [
  "add_marker", "animate", "app_settings", "apply_effect", "batch", "beat_markers", "captions", "check_export", "check_for_updates", "close_project", "create_bin", "create_sequence",
  "cut_to_beat", "delete_clips", "detect_scenes", "duck_music", "duplicate_clip", "duplicate_sequence", "edit_item", "edit_keyframes",
  "edit_marker", "edit_media", "encode", "export_sequence", "export_timeline", "find_presets", "get_clip",
  "get_item", "get_project", "get_sequence", "grade", "guide", "import_from", "import_media", "insert_mogrt", "list_effects",
  "measure_frames", "metadata", "new_project", "open_project", "place_clip", "preview_frame", "properties", "reframe", "remove_effect",
  "remove_silence", "review_edit", "run_script", "save_project", "selection", "set_clip", "set_param", "set_sequence", "set_track", "source_monitor",
  "split_clip", "subsequence", "titles", "transcribe", "transition", "uxp_docs", "watch_events",
];

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const root = mkdtempSync(join(tmpdir(), "prm-e2e-"));
const home = join(root, "home");
const bridgeDir = join(home, ".pre-motion", "bridges");
const allowed = join(root, "allowed");
const presets = join(root, "presets", "4E49434B_48323634");
mkdirSync(allowed, { recursive: true });
mkdirSync(presets, { recursive: true });
writeFileSync(join(presets, "Match Source - High bitrate.epr"), "<preset/>");
writeFileSync(join(root, "presets", "Basic Title.mogrt"), "zip");

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

interface Server {
  client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<{ json: any; isError: boolean; content: any[] }>;
  pid: number;
  close(): Promise<void>;
}

async function startServer(env: Record<string, string> = {}, clientName = "e2e"): Promise<Server> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: {
      ...getDefaultEnvironment(),
      TMPDIR: tmpdir(),
      PRE_MOTION_BRIDGE_DIR: bridgeDir,
      PRE_MOTION_ALLOWED_DIRS: [allowed, join(root, "presets"), tmpdir()].join(":"),
      PRE_MOTION_PRESET_DIRS: join(root, "presets"),
      PRE_MOTION_CONNECT_WAIT_MS: "300",
      PRE_MOTION_PREMIERE_PREFS: "0",
      PRE_MOTION_UPDATE_CHECK: "0",
      PRE_MOTION_TITLES_DIR: join(home, ".pre-motion", "titles"),
      // Never reach GitHub from tests.
      PRE_MOTION_DOCS_TREE_URL: "http://127.0.0.1:9/tree",
      PRE_MOTION_DOCS_RAW_URL: "http://127.0.0.1:9",
      PRE_MOTION_DOCS_DIR: join(root, "docs-cache"),
      PRE_MOTION_TOOLS: "all",
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: clientName, version: "1.0.0" });
  await client.connect(transport);
  const pid = transport.pid!;
  // The bridge file is written before stdio is served, so it exists once connected.
  assert.ok(existsSync(join(bridgeDir, `${pid}.json`)), "bridge file written");
  const s: Server = {
    client,
    pid,
    async call(name, args = {}) {
      const r = (await client.callTool({ name, arguments: args })) as { content: any[]; isError?: boolean };
      const text = r.content.find((c) => c.type === "text")?.text ?? "";
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { json, isError: r.isError === true, content: r.content };
    },
    close: () => client.close(),
  };
  cleanups.push(() => client.close().catch(() => {}));
  return s;
}

async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail("timed out waiting for " + what);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function connected(opts: Parameters<typeof loadPlugin>[0] = {}) {
  const p = loadPlugin({ home, ...opts });
  cleanups.push(async () => {
    for (const c of p.plugin.conns.values()) c.ws?.close();
  });
  await p.plugin.scan();
  await until(() => [...p.plugin.conns.values()].some((c) => c.ws && c.ws.readyState === 1), "plugin connection");
  return p;
}

test("tools, slim listing, BRIDGE_DOWN without Premiere, BAD_ARGS in our format", async () => {
  const s = await startServer();
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), EXPECTED_TOOLS);
  for (const t of tools) assert.ok(t.title && t.annotations, `${t.name} has title and annotations`);
  assert.equal(tools.find((t) => t.name === "get_sequence")!.annotations!.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "delete_clips")!.annotations!.destructiveHint, true);

  const down = await s.call("get_project");
  assert.equal(down.json.error.code, "BRIDGE_DOWN");
  assert.match(down.json.error.hint, /Pre Motion/);

  const unknown = await s.call("get_project", { nope: 1 });
  assert.equal(unknown.json.error.code, "BAD_ARGS");
  assert.match(unknown.json.error.message, /nope/);
  const badClip = await s.call("set_clip", { clips: ["clip one"], shift: 1 });
  assert.equal(badClip.json.error.code, "BAD_ARGS");
  assert.match(badClip.json.error.message, /V1\.2/);

  const listed = JSON.stringify(tools);
  assert.ok(!listed.includes("$schema") && !listed.includes('"additionalProperties":false'), "listing is slimmed");
  console.error(`tools/list: ${tools.length} tools, ${listed.length} characters (~${Math.round(listed.length / 3.6)} tokens)`);
  await s.close();
});

test("an edit from import to preview and export, through the real bridge", async () => {
  const s = await startServer();
  const p = await connected();
  const media = ["a.mp4", "b.mp4"].map((n) => {
    writeFileSync(join(allowed, n), "x");
    return join(allowed, n);
  });

  // get_project points to the guide until it has been read; the guide is plain text, not JSON.
  assert.match((await s.call("get_project")).json.guide, /Call guide first/);
  const guide = await s.call("guide", { topics: ["cutting", "audio"] });
  assert.equal(guide.isError, false);
  assert.match(guide.content[0].text, /^# cutting\n- Lay clips down/);
  assert.match(guide.content[0].text, /\n\n# audio\n/);
  assert.equal((await s.call("get_project")).json.guide, undefined);
  assert.equal((await s.call("guide", { topics: ["colour"] })).json.error.code, "BAD_ARGS");

  const imp = await s.call("import_media", { paths: media });
  assert.equal(imp.isError, false, JSON.stringify(imp.json));
  const [a, b] = imp.json.items.map((i: { id: string }) => i.id);

  const seq = await s.call("create_sequence", { name: "Short", width: 1080, height: 1920, fps: 30 });
  assert.deepEqual([seq.json.width, seq.json.height], [1080, 1920]);

  // batch: place both clips, the second where the first ends, then a transition on the first one's end.
  const batch = await s.call("batch", {
    steps: [
      { tool: "place_clip", args: { item_id: a, time: 0 } },
      { tool: "place_clip", args: { item_id: b, time: "$1.tracks.0.clips.0.end" } },
      { tool: "transition", args: { clips: ["$1.placed.0"], at: "end", duration: 0.5 } },
    ],
  });
  assert.equal(batch.isError, false, JSON.stringify(batch.json));
  assert.equal(batch.json.done, 3, JSON.stringify(batch.json));
  assert.equal(batch.json.results[2].transition, "AE.ADBE Cross Dissolve New");

  const failing = await s.call("batch", { steps: [{ tool: "set_clip", args: { clips: ["V1.1"], name: "Hook" } }, { tool: "set_clip", args: { clips: ["V1.9"], name: "x" } }] });
  assert.equal(failing.json.done, 1);
  assert.deepEqual([failing.json.failed.step, failing.json.failed.error.code], [2, "NOT_FOUND"]);
  // Checked before anything runs: a bad step anywhere means nothing ran (no new undo steps either).
  const refused = await s.call("batch", { steps: [{ tool: "set_clip", args: { clips: ["V1.1"], name: "x" } }, { tool: "preview_frame", args: {} }] });
  assert.equal(refused.isError, true);
  assert.match(refused.json.error.message, /^Nothing ran: step 2: batch can't run preview_frame/);
  // named steps, defaults, and server-side tools as steps
  const named = await s.call("batch", {
    defaults: { get_sequence: { tracks: ["V1"] } },
    steps: [
      { tool: "get_sequence", as: "seq", args: {} },
      { tool: "set_clip", args: { clips: ["$seq.tracks.0.clips.1.id"], name: "Second" } },
      { tool: "review_edit", args: {} },
    ],
  });
  assert.equal(named.isError, false, JSON.stringify(named.json));
  // step 1's V1 was listed again by step 2 (whose ids are current): only step 2 shows it; the reference used it whole
  assert.deepEqual([named.json.results[0].tracks, named.json.results[0].tracks_later], [undefined, ["V1"]]);
  assert.deepEqual(named.json.results[1].tracks[0].clips.map((c: { id: string; name: string }) => [c.id, c.name]), [["V1.2", "Second"]], "only the renamed clip");
  assert.ok(named.json.results[2].issues || named.json.results[2].ok);

  const got = await s.call("get_sequence", {});
  const v1 = got.json.tracks.find((t: { id: string }) => t.id === "V1");
  assert.deepEqual(v1.clips.map((c: any) => [c.id, c.name, c.start]), [["V1.1", "Hook", 0], ["V1.2", "Second", 10]]);

  // review_edit: a vertical edit opening on a 10 s shot; the clips' own sound is dialogue.
  const rev = await s.call("review_edit", {});
  assert.equal(rev.isError, false, JSON.stringify(rev.json));
  assert.deepEqual(rev.json.issues.map((i: { rule: string }) => i.rule), ["slow_open"]);
  assert.deepEqual(rev.json.assumed, { music: [], dialogue: ["A1"] });
  assert.deepEqual(rev.json.warn, [], "slow_open is a note");
  assert.match(rev.json.fixes.slow_open, /./, "the fix once per rule");
  assert.equal(rev.json.issues[0].fix, undefined);

  // Several times: one tiled image (frames side by side), or one image each with sheet false.
  const prev = await s.call("preview_frame", { times: [1, 12], width: 270 });
  assert.equal(prev.isError, false, JSON.stringify(prev.json));
  assert.deepEqual(prev.json, { sequence: "Short", width: 270, height: 480, times: [1, 12], sheet: { cols: 2, rows: 1 } });
  const imgs = prev.content.filter((c) => c.type === "image");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].mimeType, "image/png");
  const tiled = decodePng(Buffer.from(imgs[0].data, "base64"));
  assert.deepEqual([tiled.width, tiled.height], [270 * 2 + 4, 480]);
  const each = await s.call("preview_frame", { times: [1, 12], width: 270, sheet: false });
  assert.equal(each.content.filter((c) => c.type === "image").length, 2);
  assert.ok(!readdirSync(join(tmpdir(), "pre-motion")).some((d) => d.startsWith("frames-") && readdirSync(join(tmpdir(), "pre-motion", d)).length), "frames are cleaned up");

  // measure_frames: numbers, no images; the fake renders flat grey, so every clip matches the reference.
  const scopes = await s.call("measure_frames", { clips: ["V1.2"], reference: "V1.1", samples: 2, width: 64 });
  assert.equal(scopes.isError, false, JSON.stringify(scopes.json));
  assert.equal(scopes.content.filter((c) => c.type === "image").length, 0);
  assert.deepEqual(scopes.json.clips.map((c: any) => [c.clip, c.times.length, c.reference ?? false]), [["V1.1", 2, true], ["V1.2", 2, false]]);
  assert.deepEqual(scopes.json.clips[1].match, { exposure: 0, shadows: 0, highlights: 0, saturation: 1, white_balance: { r: 0, b: 0, warmer: false } });
  assert.equal(scopes.json.clips[0].luma.p50, 0.502);
  const at = await s.call("measure_frames", { times: [1], region: [0, 0, 0.5, 0.5] });
  assert.deepEqual(at.json.frames.map((f: any) => [f.time, f.neutral]), [[1, { r: 1, b: 1, share: 1 }]]);
  assert.equal((await s.call("measure_frames", { clips: ["A1.1"] })).json.error.code, "BAD_ARGS");
  assert.equal((await s.call("measure_frames", { clips: ["V1.9"] })).json.error.code, "NOT_FOUND");
  assert.ok(!readdirSync(join(tmpdir(), "pre-motion")).some((d) => d.startsWith("measure-")), "measured frames are cleaned up");

  // captions: an SRT from the clip's transcript, at timeline times; the file is checked against the sandbox.
  const srt = join(allowed, "short.srt");
  assert.equal((await s.call("captions", { clip: "V1.1", output: srt })).json.error.code, "NOT_FOUND", "no transcript yet");
  await s.call("transcribe", { action: "transcribe", item_id: a });
  const cap = await s.call("captions", { clip: "V1.1", output: srt });
  assert.equal(cap.isError, false, JSON.stringify(cap.json));
  assert.deepEqual([cap.json.cues, cap.json.first[0].text], [1, "Hello there."]);
  assert.match(readFileSync(srt, "utf8"), /^1\n00:00:00,500 --> 00:00:02,300\nHello there\.\n$/);
  assert.equal((await s.call("captions", { clip: "V1.1", output: join(allowed, "x.txt") })).json.error.code, "BAD_ARGS");
  assert.equal((await s.call("captions", { clip: "V1.1", output: "/etc/x.srt" })).json.error.code, "FORBIDDEN");

  // titles: an FCP XML Premiere imports as text graphics in a new sequence, nested on a new top track
  const tl = await s.call("titles", { lines: [{ text: "Hello & <welcome>", start: 0.5, end: 2 }, { text: "Second", start: 2.5, end: 4, position: "lower_third" }] });
  assert.equal(tl.isError, false, JSON.stringify(tl.json));
  assert.deepEqual([tl.json.count, tl.json.first[0].text, tl.json.name], [2, "Hello & / <welcome>", "Titles - Short"], "12% of 1080 fits ~12 characters a line: wrapped");
  assert.ok(tl.json.placed.some((id: string) => id.startsWith(tl.json.track + ".")), JSON.stringify(tl.json));
  const xmls = readdirSync(join(home, ".pre-motion", "titles"));
  assert.equal(xmls.length, 1);
  const xml = readFileSync(join(home, ".pre-motion", "titles", xmls[0]), "utf8");
  assert.match(xml, /<value>Hello &amp;&#13;&lt;welcome&gt;<\/value>/, "escaped, the wrapped lines joined by a carriage return");
  assert.match(xml, /<start>15<\/start><end>60<\/end>/, "frames at the sequence's rate");
  const nested = (await s.call("get_sequence", { tracks: [tl.json.track] })).json.tracks[0].clips;
  assert.deepEqual(nested.map((c: { start: number }) => c.start), [0]);
  // captions on the picture from the transcript
  const bc = await s.call("titles", { from_clip: "V1.1", place: false });
  assert.deepEqual([bc.json.count, bc.json.first[0].text, bc.json.placed], [1, "Hello there.", undefined]);
  assert.equal((await s.call("titles", {})).json.error.code, "BAD_ARGS", "lines or from_clip");

  const found = await s.call("find_presets", { query: "h264 high", kind: "export" });
  assert.equal(found.json.presets.length, 1);
  assert.equal(found.json.presets[0].format, "H264");
  const out = join(allowed, "short.mp4");
  const exp = await s.call("export_sequence", { output: out, preset: found.json.presets[0].path });
  assert.equal(exp.isError, false, JSON.stringify(exp.json));
  assert.equal(exp.json.bytes, 1024);
  // the fake writes 1 KB of nothing: the check after the export says it isn't media (or is skipped without ffmpeg)
  if (hasFfmpeg) assert.match(exp.json.check.issues[0], /no video or audio stream/);
  else assert.match(exp.json.check.skipped, /ffmpeg not found/);
  const noCheck = await s.call("export_sequence", { output: out, preset: found.json.presets[0].path, check: false });
  assert.equal(noCheck.json.check, undefined);

  // The sandbox: paths outside the allowed folders, and relative paths, never reach Premiere.
  const code = async (tool: string, args: Record<string, unknown>) => (await s.call(tool, args)).json.error?.code;
  assert.equal(await code("import_media", { paths: ["/etc/hosts"] }), "FORBIDDEN");
  assert.equal(await code("import_media", { paths: ["relative.mp4"] }), "BAD_ARGS");
  assert.equal(await code("export_sequence", { output: "/etc/x.mp4", preset: found.json.presets[0].path }), "FORBIDDEN");
  assert.equal(await code("batch", { steps: [{ tool: "import_media", args: { paths: ["/etc/hosts"] } }] }), undefined, "batch reports, not throws");
  const sandboxed = await s.call("batch", { steps: [{ tool: "import_media", args: { paths: ["/etc/hosts"] } }] });
  assert.equal(sandboxed.json.failed.error.code, "FORBIDDEN");
  assert.equal(await code("transition", { clips: ["A1.1"] }), "UNSUPPORTED");
  assert.equal(await code("run_script", { code: "return 1" }), "FORBIDDEN");
  // One undo step per change; failed and refused calls left none.
  assert.deepEqual(p.state.transactions, ["MCP: sequence settings", "MCP: place clip", "MCP: place clip", "MCP: add transition", "MCP: set clip", "MCP: set clip", "MCP: place clip"], "the last: titles nested on its track");
  // close_project closes only the project it names, and only with save or discard.
  assert.equal(await code("close_project", { path: "/other/Other.prproj", discard: true }), "BAD_ARGS");
  assert.equal(await code("close_project", { path: "/projects/Test.prproj" }), "BAD_ARGS");
  assert.equal(p.current()!.closed, false, "nothing was closed");
  assert.equal(await code("app_settings", { scratch_disks: { auto_save: "my_documents" } }), undefined, "one scratch disk at a time");
  // the token meter reached the panel over the bridge
  await until(() => [...p.plugin.usage.values()].some((u) => u.calls > 20), "usage in the panel");
  const meter = [...p.plugin.usage.values()].find((u) => u.calls > 20)!;
  assert.ok(meter.tokens > 1000, `~${meter.tokens} tokens`);
  await s.close();
});

test("run_script when enabled; an outdated plugin build is reported", async () => {
  const s = await startServer({ PRE_MOTION_ALLOW_SCRIPT: "1" });
  await connected({ build: "old-build" });
  const r = await s.call("run_script", { code: "return { seqs: (await project.getSequences()).length }" });
  assert.deepEqual(r.json, { seqs: 0 });
  const warning = r.content.map((c) => c.text ?? "").find((t: string) => t.includes("warning"));
  assert.match(warning, /older build of the plugin/);
  await s.close();
});


test("editing crafts: reframe, animate, duck_music, remove_silence, beat_markers, cut_to_beat", { skip: !hasFfmpeg && "needs ffmpeg" }, async () => {
  const s = await startServer();
  const p = await connected();
  // real media, so ffprobe and beat detection read real files: a 1280x720 take, and 10 s of a 120 BPM pulse
  const take = join(allowed, "take.mp4");
  const music = join(allowed, "pulse.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=10", "-f", "lavfi", "-i", "sine=frequency=300:duration=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", take]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=0.9*sin(2*PI*60*t)*exp(-mod(t-0.25\\,0.5)*30)*gte(t\\,0.25):d=10:s=44100", music]);
  const imp = await s.call("import_media", { paths: [take, music] });
  const [t, m] = imp.json.items.map((i: { id: string }) => i.id);
  await s.call("create_sequence", { name: "Vertical", width: 1080, height: 1920, fps: 30 });
  await s.call("place_clip", { item_id: t, time: 0 });
  await s.call("place_clip", { item_id: m, time: 0, audio_track: "A2" });
  const val = async (clip: string, effect: string, param: string) =>
    (await s.call("get_clip", { clip, effect })).json.effects[0].params.find((x: { name: string }) => x.name === param);

  // reframe: 1280x720 into 1080x1920 fills the height (1920 / 720 = 266.67%)
  const rf = await s.call("reframe", { focus: [0.4, 0.5] });
  assert.equal(rf.isError, false, JSON.stringify(rf.json));
  assert.deepEqual(rf.json.clips.map((c: any) => [c.clip, c.source, c.scale]), [["V1.1", [1280, 720], 266.67]]);
  assert.ok(rf.json.clips[0].position[0] > 0.5, "subject left of centre: the picture moves right");
  assert.equal((await val("V1.1", "Motion", "Scale")).value, 266.67);

  // animate: a push from the current scale, linear over the clip
  const an = await s.call("animate", { clips: ["V1.1"], move: "push_in", amount: 5 });
  assert.equal(an.isError, false, JSON.stringify(an.json));
  assert.deepEqual(an.json.clips[0].set[0].keyframes, [[0, 266.67], [10, 280]]);
  assert.deepEqual((await val("V1.1", "Motion", "Scale")).keyframes, [0, 10]);
  assert.equal((await s.call("animate", { clips: ["A1.1"], move: "fade" })).json.error.code, "BAD_ARGS");

  // duck_music: the take's transcript (Hello there., 0.5-1.9 s) ducks the guessed music track A2
  await s.call("transcribe", { action: "transcribe", item_id: t });
  const dk = await s.call("duck_music", {});
  assert.equal(dk.isError, false, JSON.stringify(dk.json));
  assert.deepEqual(dk.json.speech, { tracks: ["A1"], from: { "A1.1": "transcript" } });
  assert.deepEqual([dk.json.music[0].clip, dk.json.music[0].dips], ["A2.1", 1]);
  const keys = (await s.call("edit_keyframes", { clip: "A2.1", effect: "Volume", param: "Level" })).json.keyframes;
  assert.deepEqual(keys.map((k: { time: number }) => k.time), [0, 0.2, 0.5, 1.9, 2.4, 8.5, 10]);
  assert.ok(Math.abs(keys[2].value + 15) < 0.05, "ducked 15 dB (dB to gain and back rounds)");

  // beat_markers: 120 BPM from the file, markers named Beat every 2 beats (once a second), from 0.25 s
  const bm = await s.call("beat_markers", { clip: "A2.1", every: 2 });
  assert.equal(bm.isError, false, JSON.stringify(bm.json));
  assert.ok(Math.abs(bm.json.bpm - 120) < 2, `bpm ${bm.json.bpm}`);
  for (const [i, b] of bm.json.times.entries()) assert.ok(Math.abs(b - (0.25 + i)) < 1 / 30, `beat ${b}`);
  const marked = (await s.call("get_sequence", {})).json.markers.filter((x: { name: string }) => x.name === "Beat");
  assert.equal(marked.length, bm.json.times.length);

  // remove_silence: the take keeps 0.5-1.9 s of speech (padded, on frames), the gap after it closes
  const dry = await s.call("remove_silence", { clip: "V1.1", dry_run: true });
  assert.deepEqual([dry.json.pieces, dry.json.linked, dry.json.ranges], [1, ["A1.1"], [[0.367, 2.033]]]);
  assert.equal(p.state.transactions.filter((x: string) => x === "MCP: delete clips").length, 0, "dry run changed nothing");
  // a second take after it, to see the gap close
  await s.call("place_clip", { item_id: t, time: 10, in: 3, out: 6 });
  const rs = await s.call("remove_silence", { clip: "V1.1", punch_in: 10 });
  assert.equal(rs.isError, false, JSON.stringify(rs.json));
  assert.deepEqual([rs.json.start, rs.json.end, rs.json.closed_gap.shifted], [0, 1.667, 2]);
  const a2 = (await s.call("get_sequence", { tracks: ["A2"] })).json.tracks[0].clips;
  assert.deepEqual(a2.map((c: any) => [c.start, c.end]), [[0, 10]], "the music under the take stays where it was");
  const v1 = (await s.call("get_sequence", { tracks: ["V1", "A1"] })).json.tracks;
  assert.deepEqual(v1[0].clips.map((c: any) => [c.start, c.end, c.in, c.out]), [[0, 1.667, 0.367, 2.033], [1.667, 4.667, 3, 6]]);
  assert.deepEqual(v1[1].clips.map((c: any) => [c.start, c.end]), [[0, 1.667], [1.667, 4.667]], "linked audio rebuilt and moved too");
  assert.match(rs.json.note, /effects on the original clip/);

  // cut_to_beat: the two shots, cut on the Beat markers (every 2 beats = 0.25, 1.25, 2.25...)
  const plan = await s.call("cut_to_beat", { clips: ["V1.1", "V1.2"], start: 0.25, dry_run: true });
  assert.equal(plan.isError, false, JSON.stringify(plan.json));
  // each shot ends on a Beat marker: the first (1.67 s) on the beat nearest, about 2 s on; the second keeps about 3 s
  const beatAt = (t: number) => marked.some((x: { time: number }) => Math.abs(x.time - t) < 0.002);
  for (const x of plan.json.shots) assert.ok(beatAt(x.start + x.length), `${x.clip} ends on a beat`);
  assert.deepEqual(plan.json.shots.map((x: any) => Math.round(x.length)), [2, 3]);
  assert.equal(plan.json.in_the_way, undefined);
  const cut = await s.call("cut_to_beat", { clips: ["V1.1", "V1.2"], start: 0.25 });
  assert.equal(cut.isError, false, JSON.stringify(cut.json));
  const after = (await s.call("get_sequence", { tracks: ["V1"] })).json.tracks[0].clips;
  assert.equal(after.length, 2);
  for (const [i, c] of after.entries()) {
    const want = plan.json.shots[i];
    assert.ok(Math.abs(c.start - want.start) <= 1 / 30 + 0.001 && Math.abs(c.end - (want.start + want.length)) <= 1 / 30 + 0.001, `${c.id} at ${c.start}-${c.end}`);
  }
  assert.equal(after[1].start, after[0].end, "back to back, no seam");

  // check_export: a real file, its length against what was expected
  const ck = await s.call("check_export", { path: take, expected: 10 });
  assert.equal(ck.isError, false, JSON.stringify(ck.json));
  assert.deepEqual([ck.json.duration, ck.json.video, ck.json.audio], [10, true, true]);
  assert.ok(ck.json.loudness_lufs < -10 && ck.json.loudness_lufs > -30, String(ck.json.loudness_lufs));
  assert.match((await s.call("check_export", { path: take, expected: 14 })).json.issues[0], /cut short/);
  assert.equal((await s.call("check_export", { path: join(allowed, "nope.mp4") })).json.error.code, "NOT_FOUND");
  assert.equal((await s.call("check_export", { path: "/etc/hosts" })).json.error.code, "FORBIDDEN");
  await s.close();
});

test("tool listing: other clients get the core and the rest by name; Claude Code gets everything", async () => {
  const desktop = await startServer({ PRE_MOTION_TOOLS: "" }, "claude-ai");
  const listed = (await desktop.client.listTools()).tools.map((t) => t.name);
  for (const t of ["get_item", "watch_events", "run_script", "app_settings"]) assert.ok(!listed.includes(t), `${t} not listed`);
  for (const t of ["guide", "place_clip", "remove_silence", "transcribe", "captions", "load_tools"]) assert.ok(listed.includes(t), `${t} listed`);
  assert.match(desktop.client.getInstructions() ?? "", /More tools, not listed.*get_item.*watch_events.*load_tools lists them/s);
  // a hidden tool still runs when called (as a batch step would)
  assert.equal((await desktop.call("uxp_docs", {})).json.error.code, "BAD_ARGS");
  const loaded = await desktop.call("load_tools", { tools: ["get_item", "watch_events"] });
  assert.deepEqual(loaded.json.listed, ["get_item", "watch_events"]);
  const now = (await desktop.client.listTools()).tools.map((t) => t.name);
  assert.ok(now.includes("get_item") && now.includes("watch_events") && !now.includes("run_script"));
  assert.equal((await desktop.call("load_tools", { tools: ["nope"] })).json.error.code, "NOT_FOUND");
  await desktop.call("load_tools", {});
  assert.ok(!(await desktop.client.listTools()).tools.some((t) => t.name === "load_tools"), "load_tools goes once nothing is hidden");
  const small = JSON.stringify(listed).length;
  await desktop.close();

  const code = await startServer({ PRE_MOTION_TOOLS: "" }, "claude-code");
  const all = (await code.client.listTools()).tools;
  assert.deepEqual(all.map((t) => t.name).sort(), EXPECTED_TOOLS);
  assert.doesNotMatch(code.client.getInstructions() ?? "", /More tools, not listed/);
  console.error(`tools/list for other clients: ${listed.length} tools; for Claude Code: ${all.length}`);
  void small;
  await code.close();
});
