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
