// WsBridge against a stand-in plugin over a real WebSocket: calls that change the project say so (the plugin waits
// for Premiere first), the busy file other plugins read exists only while a call runs, and patient mode (Media
// Intelligence on) reaches the plugin and lengthens the timeout.
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { WsBridge } from "../src/bridge.ts";

async function setup(patient: () => boolean) {
  const root = mkdtempSync(join(tmpdir(), "pm-bridge-"));
  const busyDir = join(root, "busy");
  const bridge = await WsBridge.start({ dir: join(root, "bridges"), version: "t", timeoutMs: 300, patient, patientTimeoutMs: 900, busyDir, connectWaitMs: 2000 });
  const info = JSON.parse(readFileSync(bridge.file, "utf8")) as { port: number; token: string };
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/?token=${info.token}`);
  const got: Array<Record<string, unknown>> = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "hello", version: "t" }));
  const busyFile = join(busyDir, `${process.pid}.json`);
  return { bridge, ws, got, busyFile, close: async () => (ws.close(), await bridge.close()) };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("bridge: a changing call carries changes; the busy file exists while it runs and goes after", async () => {
  const s = await setup(() => false);
  try {
  const call = s.bridge.call("set_clip", { clips: ["V1.1"] }, { changes: true });
  await until(() => s.got.some((m) => m.type === "call"));
  const sent = s.got.find((m) => m.type === "call")!;
  assert.equal(sent.changes, true);
  assert.ok(existsSync(s.busyFile), "busy while the call runs");
  assert.equal(JSON.parse(readFileSync(s.busyFile, "utf8")).cmd, "set_clip");
  s.ws.send(JSON.stringify({ type: "result", id: sent.id, result: { ok: 1 } }));
  assert.deepEqual(await call, { ok: 1 });
  assert.ok(!existsSync(s.busyFile), "idle again");
  // a read says nothing about changes; quick mode is never announced (the plugin starts quick)
  const read = s.bridge.call("get_sequence", {});
  await until(() => s.got.filter((m) => m.type === "call").length === 2);
  const r = s.got.filter((m) => m.type === "call")[1];
  assert.equal(r.changes, undefined);
  assert.ok(!s.got.some((m) => m.type === "mode"));
  s.ws.send(JSON.stringify({ type: "result", id: r.id, result: {} }));
  await read;
  // a timed-out call leaves no busy file either
  await assert.rejects(s.bridge.call("set_clip", {}, { changes: true }), /no answer from Premiere in 0 s/);
  assert.ok(!existsSync(s.busyFile));
  } finally {
    await s.close();
  }
});

test("bridge: patient mode (Media Intelligence on) is sent to the plugin when it changes, and calls get the longer timeout", async () => {
  let on = true;
  const s = await setup(() => on);
  try {
  const started = Date.now();
  await assert.rejects(s.bridge.call("set_param", {}, { changes: true }), /TIMEOUT|no answer/);
  assert.ok(Date.now() - started >= 850, "the patient timeout (900 ms here)");
  on = false;
  const quick = Date.now();
  await assert.rejects(s.bridge.call("set_param", {}, { changes: true }), /no answer/);
  assert.ok(Date.now() - quick < 800, "the quick timeout (300 ms here)");
  assert.deepEqual(s.got.filter((m) => m.type === "mode").map((m) => m.patient), [true, false], "sent once per change");
  } finally {
    await s.close();
  }
});

test("bridge: a craft's step is patient: the plugin is told so and the call gets the longer timeout, in quick mode too", async () => {
  const s = await setup(() => false);
  try {
    const started = Date.now();
    await assert.rejects(s.bridge.call("place_clip", {}, { changes: true, patient: true }), /no answer/);
    assert.ok(Date.now() - started >= 850, "the patient timeout (900 ms here) though Media Intelligence is off");
    const sent = s.got.find((m) => m.type === "call")!;
    assert.deepEqual([sent.changes, sent.patient], [true, true]);
  } finally {
    await s.close();
  }
});
