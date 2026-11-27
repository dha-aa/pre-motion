// Contact sheets (src/image.ts): PNGs our own decoder reads back, frames in reading order, fitted to the edge.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { contactSheet, encodePng, grid, resize } from "../src/image.ts";
import { decodePng, type Pixels } from "../src/png.ts";

function solid(w: number, h: number, [r, g, b]: [number, number, number]): Pixels {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb.set([r, g, b], i * 3);
  return { width: w, height: h, rgb };
}
const at = (p: Pixels, x: number, y: number) => Array.from(p.rgb.subarray((y * p.width + x) * 3, (y * p.width + x) * 3 + 3));

test("encodePng round-trips through decodePng", () => {
  const img = solid(7, 3, [10, 200, 30]);
  img.rgb.set([255, 0, 0], 0);
  const back = decodePng(encodePng(img));
  assert.equal(back.width, 7);
  assert.equal(back.height, 3);
  assert.deepEqual(Array.from(back.rgb), Array.from(img.rgb));
});

test("grid: as square as it can be, never taller than wide", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 9].map((n) => Object.values(grid(n))), [[1, 1], [2, 1], [2, 2], [2, 2], [3, 2], [3, 2], [3, 3], [3, 3]]);
});

test("contactSheet: frames left to right then down, fitted to maxEdge, black between", () => {
  const colours: Array<[number, number, number]> = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]];
  const sheet = contactSheet(colours.map((c) => solid(640, 360, c)), 1280);
  assert.ok(Math.max(sheet.width, sheet.height) <= 1280);
  const { cols } = grid(6);
  const cw = (sheet.width - 4 * (cols - 1)) / cols;
  const ch = (sheet.height - 4) / 2;
  assert.ok(Math.abs(cw / ch - 640 / 360) < 0.02, "cells keep the frame's aspect (to the pixel)");
  colours.forEach((c, k) => {
    const x = Math.round((k % cols) * (cw + 4) + cw / 2);
    const y = Math.round(Math.floor(k / cols) * (ch + 4) + ch / 2);
    assert.deepEqual(at(sheet, x, y), c, `frame ${k + 1}`);
  });
  assert.deepEqual(at(sheet, Math.round(cw + 2), 5), [0, 0, 0], "gap");
  // small frames are not enlarged
  const small = contactSheet([solid(100, 50, [1, 2, 3]), solid(100, 50, [1, 2, 3])], 1280);
  assert.deepEqual([small.width, small.height], [204, 50]);
});

test("resize averages", () => {
  const img = solid(4, 2, [0, 0, 0]);
  img.rgb.set([200, 100, 50], 0);
  assert.deepEqual(at(resize(img, 2, 1), 0, 0), [50, 25, 12]);
});
