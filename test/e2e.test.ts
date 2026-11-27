// End to end without Premiere: the built server (dist/index.js) over stdio with a real MCP client, and the
// real plugin (plugin/js/main.js, in a vm with the fake Premiere) connected to it over a real WebSocket.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { decodePng } from "../src/png.ts";
import { loadPlugin } from "./plugin-harness.ts";

const EXPECTED_TOOLS = [
  "add_marker", "app_settings", "apply_effect", "batch", "captions", "close_project", "create_bin", "create_sequence",
  "delete_clips", "detect_scenes", "duplicate_clip", "duplicate_sequence", "edit_item", "edit_keyframes",
  "edit_marker", "edit_media", "encode", "export_sequence", "export_timeline", "find_presets", "get_clip",
  "get_item", "get_project", "get_sequence", "grade", "guide", "import_from", "import_media", "insert_mogrt", "list_effects",
  "measure_frames", "metadata", "new_project", "open_project", "place_clip", "preview_frame", "properties", "remove_effect",
  "review_edit", "run_script", "save_project", "selection", "set_clip", "set_param", "set_sequence", "set_track", "source_monitor",
  "split_clip", "subsequence", "transcribe", "transition", "uxp_docs", "watch_events",
];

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

async function startServer(env: Record<string, string> = {}): Promise<Server> {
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
      // Never reach GitHub from tests.
      PRE_MOTION_DOCS_TREE_URL: "http://127.0.0.1:9/tree",
      PRE_MOTION_DOCS_RAW_URL: "http://127.0.0.1:9",
      PRE_MOTION_DOCS_DIR: join(root, "docs-cache"),
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "e2e", version: "1.0.0" });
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
  assert.deepEqual(named.json.results[0].tracks.map((t: { id: string }) => t.id), ["V1"]);
  assert.equal(named.json.results[1].tracks[0].clips[1].name, "Second");
  assert.ok(named.json.results[2].summary);

  const got = await s.call("get_sequence", {});
  const v1 = got.json.tracks.find((t: { id: string }) => t.id === "V1");
  assert.deepEqual(v1.clips.map((c: any) => [c.id, c.name, c.start]), [["V1.1", "Hook", 0], ["V1.2", "Second", 10]]);

  // review_edit: a vertical edit opening on a 10 s shot; the clips' own sound is dialogue.
  const rev = await s.call("review_edit", {});
  assert.equal(rev.isError, false, JSON.stringify(rev.json));
  assert.deepEqual(rev.json.issues.map((i: { rule: string }) => i.rule), ["slow_open"]);
  assert.deepEqual(rev.json.assumed, { music: [], dialogue: ["A1"] });
  assert.equal(rev.json.summary, "0 warning(s), 1 note(s)");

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

  const found = await s.call("find_presets", { query: "h264 high", kind: "export" });
  assert.equal(found.json.presets.length, 1);
  assert.equal(found.json.presets[0].format, "H264");
  const out = join(allowed, "short.mp4");
  const exp = await s.call("export_sequence", { output: out, preset: found.json.presets[0].path });
  assert.equal(exp.isError, false, JSON.stringify(exp.json));
  assert.equal(exp.json.bytes, 1024);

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
  assert.deepEqual(p.state.transactions, ["MCP: sequence settings", "MCP: place clip", "MCP: place clip", "MCP: add transition", "MCP: set clip", "MCP: set clip"]);
  // close_project closes only the project it names, and only with save or discard.
  assert.equal(await code("close_project", { path: "/other/Other.prproj", discard: true }), "BAD_ARGS");
  assert.equal(await code("close_project", { path: "/projects/Test.prproj" }), "BAD_ARGS");
  assert.equal(p.current()!.closed, false, "nothing was closed");
  assert.equal(await code("app_settings", { scratch_disks: { auto_save: "my_documents" } }), undefined, "one scratch disk at a time");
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
