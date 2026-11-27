// Things that must agree across files.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveRefs } from "../src/tools/meta.ts";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const dir = (p: string) => readdirSync(new URL("../" + p, import.meta.url)).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));

test("one version in package.json, the plugin manifest and the plugin code", () => {
  const v = JSON.parse(read("package.json")).version;
  assert.equal(JSON.parse(read("plugin/manifest.json")).version, v);
  assert.match(read("plugin-src/core.ts"), new RegExp(`const PLUGIN_VERSION = "${v.replace(/\./g, "\\.")}"`));
});

test("every server schema is strict (unknown keys rejected)", () => {
  for (const f of dir("src/tools")) assert.doesNotMatch(read("src/tools/" + f), /\bz\.object\(/, f);
});

test("every tool the server forwards has a plugin command of the same name, and no command is unused", () => {
  const server = new Set<string>();
  for (const f of dir("src/tools")) {
    const src = read("src/tools/" + f);
    for (const m of src.matchAll(/r\.bridged\(\s*"(\w+)"/g)) server.add(m[1]);
    for (const m of src.matchAll(/r\.call\(\s*"(\w+)"/g)) server.add(m[1]);
  }
  const plugin = new Set<string>();
  for (const f of dir("plugin-src")) for (const m of read("plugin-src/" + f).matchAll(/^commands\.(\w+) = /gm)) plugin.add(m[1]);
  assert.deepEqual([...server].sort(), [...plugin].sort());
});

test("every Premiere change goes through commit() or an explicit lockedAccess", () => {
  for (const f of dir("plugin-src")) {
    const src = read("plugin-src/" + f);
    // executeTransaction only inside lockedAccess: core's commit and the two callback-scoped cases.
    const tx = src.match(/executeTransaction\(/g)?.length ?? 0;
    const locks = src.match(/lockedAccess\(/g)?.length ?? 0;
    assert.ok(tx <= locks, `${f}: ${tx} executeTransaction but ${locks} lockedAccess`);
  }
});

test("batch references", () => {
  const results = [{ placed: ["V1.1", "A1.1"], tracks: [{ clips: [{ end: 10 }] }] }];
  assert.deepEqual(resolveRefs({ clip: "$1.placed.0", t: "$1.tracks.0.clips.0.end", keep: "$x", n: 3 }, results), { clip: "V1.1", t: 10, keep: "$x", n: 3 });
  assert.deepEqual(resolveRefs(["$1"], results), [results[0]]);
  assert.throws(() => resolveRefs("$2.placed", results), /refers to step 2/);
  assert.throws(() => resolveRefs("$1.nope", results), /has no "nope"/);
});

test("preset folders: the newest installed Premiere and Media Encoder, found by year", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { defaultPresetDirs } = await import("../src/config.ts");
  const apps = mkdtempSync(join(tmpdir(), "prm-apps-"));
  for (const d of ["Adobe Premiere Pro 2026", "Adobe Premiere Pro 2027", "Adobe Premiere Pro Beta", "Adobe Media Encoder 2027", "Adobe After Effects 2028"]) mkdirSync(join(apps, d));
  assert.deepEqual(defaultPresetDirs(apps, "/home/u"), [
    join(apps, "Adobe Media Encoder 2027", "Adobe Media Encoder 2027.app", "Contents", "MediaIO", "systempresets"),
    join(apps, "Adobe Premiere Pro 2027", "Adobe Premiere Pro 2027.app", "Contents", "Settings", "SequencePresets"),
    join(apps, "Adobe Premiere Pro 2027", "Adobe Premiere Pro 2027.app", "Contents", "Essential Graphics"),
    join("/home/u", "Documents", "Adobe"),
  ]);
  assert.deepEqual(defaultPresetDirs(join(apps, "missing"), "/home/u"), [join("/home/u", "Documents", "Adobe")]);
});

test("close_project's path check: the same file through a symlink is the same project (macOS /var is /private/var)", async () => {
  const { mkdtempSync, symlinkSync, writeFileSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { samePath } = await import("../src/tools/manage.ts");
  const real = realpathSync(mkdtempSync(join(tmpdir(), "prm-same-")));
  writeFileSync(join(real, "a.prproj"), "");
  writeFileSync(join(real, "b.prproj"), "");
  const link = join(real, "..", `${real.split("/").pop()}-link`);
  symlinkSync(real, link);
  assert.ok(samePath(join(link, "a.prproj"), join(real, "a.prproj")));
  assert.ok(!samePath(join(link, "a.prproj"), join(real, "b.prproj")));
  assert.ok(samePath("/nowhere/x/../y.prproj", "/nowhere/y.prproj"), "files that don't exist compare resolved");
});

test("the plugin sends Premiere one request at a time (no Promise.all: concurrent requests crashed Premiere 27)", () => {
  for (const f of dir("plugin-src")) {
    const code = read("plugin-src/" + f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /Promise\.all/, f);
  }
});

test("token meter: text at about 3.6 characters a token, images by their size", async () => {
  const { Usage, imageTokens, short } = await import("../src/usage.ts");
  const { encodePng } = await import("../src/image.ts");
  const png = encodePng({ width: 750, height: 100, rgb: new Uint8Array(750 * 100 * 3) }).toString("base64");
  assert.equal(imageTokens(png), 100);
  assert.equal(imageTokens("not a png"), 0);
  const u = new Usage();
  const seen: number[] = [];
  u.onChange = (t) => seen.push(t.tokens);
  u.result([{ type: "text", text: "x".repeat(36) }, { type: "image", data: png }]);
  u.result([{ type: "text", text: "{}" }]);
  assert.deepEqual(u.totals, { calls: 2, tokens: 111, list_tokens: 0 });
  assert.deepEqual(seen, [110, 111]);
  assert.deepEqual([short(950), short(12345), short(2_500_000)], ["950", "12.3k", "2.5M"]);
});
