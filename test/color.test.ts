// Colour work: grade (Lumetri by name), blend modes by name, the slim get_clip, and the scopes measure_frames uses.
import { strict as assert } from "node:assert";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { decodePng, type Pixels } from "../src/png.ts";
import { measure, toMatch } from "../src/scopes.ts";
import { loadPlugin } from "./plugin-harness.ts";
import { pngBytes } from "./png.ts";

async function setup() {
  const h = loadPlugin();
  const run = h.plugin.commands;
  const imp = await run.import_media({ paths: ["/media/a.mp4", "/media/b.mp4", "/media/music.wav"] });
  const [a, b, music] = imp.items.map((i: { id: string }) => i.id);
  await run.create_sequence({ name: "Edit" });
  await run.place_clip({ item_id: a, time: 0, video_track: "V1", audio_track: "A1" });
  await run.place_clip({ item_id: b, time: 10, video_track: "V1", audio_track: "A1" });
  return { ...h, run, music };
}

async function rejects(p: Promise<unknown>, code: string, re?: RegExp) {
  await assert.rejects(p, (e: { code: string; message: string; hint?: string }) => {
    assert.equal(e.code, code, e.message);
    if (re) assert.match(`${e.message} ${e.hint ?? ""}`, re);
    return true;
  });
}

test("grade: adds a Lumetri Color, sets settings by name in one undo step, reads, resets", async () => {
  const { run, state } = await setup();
  const before = state.transactions.length;
  const g = await run.grade({ clips: ["V1.1", "V1.2"], settings: { exposure: -0.3, temperature: 20, creative_saturation: 90, vignette: -0.6 } });
  assert.deepEqual(g, {
    added: 2,
    clips: [
      { clip: "V1.1", effect: 2, grade: { temperature: 20, exposure: -0.3, creative_saturation: 90, vignette: -0.6 } },
      { clip: "V1.2", effect: 2, grade: { temperature: 20, exposure: -0.3, creative_saturation: 90, vignette: -0.6 } },
    ],
  });
  assert.deepEqual(state.transactions.slice(before), ["MCP: add Lumetri Color", "MCP: grade"]);

  // Repeated names land in their own section: Creative > Saturation, not Basic Correction's.
  const lum = (await run.get_clip({ clip: "V1.1", effect: "Lumetri" })).effects[0].params;
  const at = (name: string) => lum.filter((p: any) => p.name === name).map((p: any) => p.value);
  assert.deepEqual(at("Saturation"), [100, 90, 100]);
  assert.deepEqual(at("Temperature"), [20, 0]);

  // Read only: no transaction. Then a change keeps the others; reset puts the rest back.
  const n = state.transactions.length;
  assert.deepEqual((await run.grade({ clips: ["V1.2"] })).clips[0].grade, { temperature: 20, exposure: -0.3, creative_saturation: 90, vignette: -0.6 });
  assert.equal(state.transactions.length, n);
  assert.deepEqual((await run.grade({ clips: ["V1.2"], settings: { tint: -5 } })).clips[0].grade, { temperature: 20, tint: -5, exposure: -0.3, creative_saturation: 90, vignette: -0.6 });
  assert.deepEqual((await run.grade({ clips: ["V1.2"], settings: { contrast: 10 }, reset: true })).clips[0].grade, { contrast: 10 });

  // A second Lumetri Color: one past the last adds it; further is refused.
  const second = await run.grade({ clips: ["V1.1"], settings: { faded_film: 25 }, lumetri: 2 });
  assert.deepEqual(second, { added: 1, clips: [{ clip: "V1.1", effect: 3, grade: { faded_film: 25 } }] });
  await rejects(run.grade({ clips: ["V1.1"], lumetri: 4 }), "NOT_FOUND", /lumetri 3/);
  await rejects(run.grade({ clips: ["A1.1"], settings: { exposure: 1 } }), "BAD_ARGS", /video/);
});

test("blend modes by name; get_clip leaves out internal parameters unless all", async () => {
  const { run } = await setup();
  const screen = await run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", value: "Screen" });
  assert.deepEqual(screen.param, { index: 1, name: "Blend Mode", value: "screen" });
  assert.equal((await run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", value: "soft_light" })).param.value, "soft light");
  assert.equal((await run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", value: "add" })).param.value, "linear dodge");
  assert.equal((await run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", value: 18 })).param.value, "normal");
  await rejects(run.set_param({ clip: "V1.1", effect: "Opacity", param: "Blend Mode", value: "glow" }), "BAD_ARGS", /screen/);

  const opacity = (await run.get_clip({ clip: "V1.1", effect: "Opacity" })).effects[0].params;
  assert.deepEqual(opacity, [{ index: 0, name: "Opacity", value: 100 }, { index: 1, name: "Blend Mode", value: "normal" }], "the second Blend Mode is left out");
  assert.equal((await run.get_clip({ clip: "V1.1", effect: "Opacity", all: true })).effects[0].params.length, 3);

  await run.grade({ clips: ["V1.1"], settings: { exposure: 1 } });
  const names = (all: boolean) => run.get_clip({ clip: "V1.1", effect: "Lumetri", all }).then((r: any) => r.effects[0].params.map((p: any) => p.name));
  const slim = await names(false);
  for (const n of ["Blob", "White Balance", "Hue vs Sat", "unused", "Custom Layer", "SemanticAutoTone Progress", "LUTAsset"]) assert.ok(!slim.includes(n), n + " is left out");
  assert.ok(slim.includes("Exposure") && slim.includes("Basic Correction"));
  const full = await names(true);
  assert.ok(full.includes("Blob") && full.includes("unused") && full.length > slim.length);
});

/** An RGB frame from a function of the pixel position. */
function frame(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Pixels {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(px(x, y), (y * w + x) * 3);
  return { width: w, height: h, rgb };
}

test("PNG decoding: the test PNG, and RGBA rows with every filter type", () => {
  const grey = decodePng(pngBytes(4, 3));
  assert.deepEqual([grey.width, grey.height, grey.rgb[0], grey.rgb[35]], [4, 3, 128, 128]);
  // 2x5 RGBA, one row per filter (0 none, 1 sub, 2 up, 3 average, 4 paeth), all decoding to the same pixels.
  const want = [10, 200, 30, 255, 40, 100, 250, 255];
  const rows: number[][] = [];
  let prev = [0, 0, 0, 0, 0, 0, 0, 0];
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let f = 0; f < 5; f++) {
    const enc = want.map((v, i) => {
      const a = i >= 4 ? want[i - 4] : 0;
      const b = prev[i];
      const c = i >= 4 ? prev[i - 4] : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][f];
      return (v - pred + 256) & 255;
    });
    rows.push([f, ...enc]);
    prev = want;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(5, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    return Buffer.concat([len, Buffer.from(t), d, Buffer.alloc(4)]);
  };
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows.flat()))), chunk("IEND", Buffer.alloc(0))]);
  const d = decodePng(png);
  for (let y = 0; y < 5; y++) assert.deepEqual([...d.rgb.subarray(y * 6, y * 6 + 6)], [10, 200, 30, 40, 100, 250], `row ${y} (filter ${y})`);
  assert.throws(() => decodePng(Buffer.from("not a png at all, not at all, no")), /not a PNG/);
});

test("scopes: exposure, white balance on neutrals, saturation, region; what matches a reference", () => {
  const ref = measure([frame(10, 10, () => [128, 128, 128])]);
  assert.deepEqual(ref.luma, { p5: 0.502, p50: 0.502, p95: 0.502, mean: 0.502 });
  assert.deepEqual(ref.neutral, { r: 1, b: 1, share: 1 });
  assert.equal(ref.saturation, 0);

  // A stop darker (half the linear light) and warm: the match asks for +1 stop and cooler.
  const dark = measure([frame(10, 10, () => [100, 93, 86])]);
  const m = toMatch(dark, ref);
  assert.ok(Math.abs(m.exposure - 1) < 0.08, `exposure ${m.exposure}`);
  assert.equal(m.white_balance!.warmer, false);
  assert.ok(m.white_balance!.r < 0 && m.white_balance!.b > 0);

  // Saturated pixels are not neutral; region measures only part of the frame (left half red, right half grey).
  const half = frame(10, 10, (x) => (x < 5 ? [200, 20, 20] : [128, 128, 128]));
  const all = measure([half]);
  assert.equal(all.neutral!.share, 0.5);
  assert.ok(all.saturation > 0.4);
  assert.equal(measure([half], [0.5, 0, 0.5, 1]).saturation, 0);
  assert.equal(measure([half], [0, 0, 0.5, 1]).neutral, undefined, "under 1% neutral: no white balance");
  assert.equal(measure([frame(4, 4, () => [255, 255, 255])]).clipped, 1);
  assert.equal(measure([frame(4, 4, () => [0, 0, 0])]).crushed, 1);
  assert.equal(toMatch(all, all).saturation, 1);
});
