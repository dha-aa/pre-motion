// The rules in CONTRIBUTING.md that code can check, each named by its section and number there. A rule enforced
// here can't be forgotten; when one fails, read the rule (and the incident under it) before changing the test.
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Bridge } from "../src/bridge.ts";
import { createServer } from "../src/server.ts";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const files = (p: string) => readdirSync(new URL("../" + p, import.meta.url)).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const plugin = files("plugin-src").map((f) => ({ f, code: noComments(read("plugin-src/" + f)) }));

/** Each top-level command or function of the plugin, by name, with its code. */
function bodies(): Array<{ f: string; name: string; code: string }> {
  const out = [];
  for (const { f, code } of plugin) {
    for (const part of code.split(/\n(?=commands\.\w+ = |async function |function )/)) {
      const m = /^(?:commands\.(\w+)|async function (\w+)|function (\w+))/.exec(part);
      if (m) out.push({ f, name: (m[1] ?? m[2] ?? m[3])!, code: part });
    }
  }
  return out;
}

/** The arguments of each `await commit(` call in some code, split at its top-level commas. */
function commitCalls(code: string): string[][] {
  const calls = [];
  for (let i = code.indexOf("await commit("); i >= 0; i = code.indexOf("await commit(", i + 1)) {
    let depth = 0;
    let j = i + 12;
    for (; j < code.length; j++) {
      if (code[j] === "(") depth++;
      else if (code[j] === ")" && --depth === 0) break;
    }
    const args: string[] = [];
    let d = 0;
    let cur = "";
    for (const ch of code.slice(i + 13, j)) {
      if ("([{".includes(ch)) d++;
      else if (")]}".includes(ch)) d--;
      if (ch === "," && d === 0) {
        args.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    if (cur.trim()) args.push(cur.trim());
    calls.push(args);
  }
  return calls;
}

test("rule 2.2: a command that commits more than once refreshes its objects on every commit after the first", () => {
  // where the commits are alternatives (only one runs), with why
  const ONE_RUNS: Record<string, string> = {
    metadata: "set_xmp and set_project are alternative branches",
    edit_item: "delete returns before the edit commit",
  };
  const bad = [];
  for (const b of bodies()) {
    const calls = commitCalls(b.code);
    if (calls.length < 2 || b.name in ONE_RUNS) continue;
    const plain = calls.slice(1).filter((args) => args.length < 4).map((args) => args[1]);
    if (plain.length) bad.push(`${b.f} ${b.name}: ${plain.join(", ")}`);
  }
  assert.deepEqual(bad, [], "pass refresh (4th argument of commit) so a retry looks the objects up again");
});

test("rule 2.3: read-only tools' plugin commands never change the project", () => {
  const stub: Bridge = { call: async () => ({}), warning: () => undefined, close: async () => {} };
  const { registry } = createServer(stub);
  const changes = bodies().filter((b) => registry.readOnly.has(b.name) && /\bcommit\(|lockedAccess\(|executeTransaction\(/.test(b.code));
  assert.deepEqual(changes.map((b) => b.name), []);
});

test("rule 2.4: every edit returns only what it changed (changed() with a snapshot taken before the edit)", () => {
  const bare = [];
  for (const { f, code } of plugin) for (const m of code.matchAll(/return changed\(([^;]*)\);/g)) if (!/before|snapshot\(/.test(m[1])) bare.push(`${f}: changed(${m[1].slice(0, 60)})`);
  assert.deepEqual(bare, []);
});

test("rule 2.5: the plugin waits through pause() (a cancelled call stops there), never a bare timer", () => {
  // pause itself; watch_events waits on purpose for the time asked (it is the call's job, not a retry)
  const ALLOWED = ["core.ts: pause", "manage.ts: watch_events"];
  const timers = [];
  for (const b of bodies()) if (/setTimeout\(/.test(b.code)) timers.push(`${b.f}: ${b.name}`);
  assert.deepEqual(timers.filter((t) => !ALLOWED.includes(t)), []);
});

test("rule 2.6: the plugin sends Premiere one request at a time (no Promise.all)", () => {
  for (const { f, code } of plugin) assert.doesNotMatch(code, /Promise\.(all|allSettled|race|any)\(/, f);
});

test("rule 2.7: plugin errors are fail(code, message, hint), never a plain Error", () => {
  for (const { f, code } of plugin) assert.doesNotMatch(code, /throw new Error\(/, f);
});

test("rule 3.2: the server never writes to stdout (it is the protocol stream)", () => {
  for (const f of [...files("src").map((x) => "src/" + x), ...files("src/tools").map((x) => "src/tools/" + x)]) assert.doesNotMatch(noComments(read(f)), /console\.(log|info)\(|process\.stdout/, f);
});

test("rule 3.4: no bare sleeps on the server either: waits poll a condition or go through the bridge's timeouts", () => {
  const sleeps = [];
  for (const f of [...files("src").map((x) => "src/" + x), ...files("src/tools").map((x) => "src/tools/" + x)]) {
    for (const m of noComments(read(f)).matchAll(/new Promise\(\(\w+\) => setTimeout\(\w+, (\d+)\)\)/g)) sleeps.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(sleeps, [], "wait for a condition with a deadline (a file that stops growing, a status), not a fixed time");
});
