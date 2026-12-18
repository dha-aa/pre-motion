// The install scripts: registering with Claude Desktop (config merge) and the install check.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { desktopConfigPath, findNode, mergeDesktopConfig, NAME } from "../scripts/register.ts";

test("register: Claude Desktop's config gains pre-motion and keeps everything else", () => {
  const before = JSON.stringify({ theme: "dark", mcpServers: { other: { command: "x", args: [] }, [NAME]: { command: "old", args: ["/old.js"], env: { PRE_MOTION_ALLOW_SCRIPT: "1" } } } });
  const m = mergeDesktopConfig(before, "/usr/local/bin/node", ["/repo/dist/index.js"]);
  assert.equal(m.changed, true);
  const cfg = JSON.parse(m.text);
  assert.equal(cfg.theme, "dark");
  assert.deepEqual(cfg.mcpServers.other, { command: "x", args: [] });
  assert.deepEqual(cfg.mcpServers[NAME], { command: "/usr/local/bin/node", args: ["/repo/dist/index.js"], env: { PRE_MOTION_ALLOW_SCRIPT: "1" } }, "the user's env stays");
  assert.equal(mergeDesktopConfig(m.text, "/usr/local/bin/node", ["/repo/dist/index.js"]).changed, false, "already registered: nothing to write");
  assert.deepEqual(JSON.parse(mergeDesktopConfig(null, "n", ["s"]).text), { mcpServers: { [NAME]: { command: "n", args: ["s"] } } });
  assert.throws(() => mergeDesktopConfig("{ broken", "n", ["s"]), "a file broken by hand is never overwritten");
  assert.throws(() => mergeDesktopConfig("[1]", "n", ["s"]), /not a JSON object/);
  assert.equal(desktopConfigPath("darwin", "/Users/u"), "/Users/u/Library/Application Support/Claude/claude_desktop_config.json");
  assert.equal(desktopConfigPath("linux", "/home/u"), null);
});

test("register: node is found on PATH as an absolute path (Claude Desktop starts with a minimal PATH)", () => {
  const dir = mkdtempSync(join(tmpdir(), "prm-node-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "node"), "");
  assert.equal(findNode(`/nowhere:${join(dir, "bin")}`, "darwin", "/fallback/node"), join(dir, "bin", "node"));
  assert.equal(findNode("/nowhere", "darwin", "/fallback/node"), "/fallback/node");
});

test("check: the built server starts and lists its tools", () => {
  const out = execFileSync(process.execPath, ["scripts/check.ts"], { encoding: "utf8", env: { ...process.env, PRE_MOTION_UPDATE_CHECK: "0", PRE_MOTION_BRIDGE_DIR: mkdtempSync(join(tmpdir(), "prm-chk-")) } });
  assert.match(out, /^Server: starts and lists \d+ tools \(v\d+\.\d+\.\d+\)\./);
  assert.match(out, /ffmpeg/);
});
