// Decodes the PNG frames Premiere writes (8 or 16 bit, grey / RGB, with or without alpha, not interlaced) to RGB.
import { inflateSync } from "node:zlib";
import { ToolError } from "./errors.ts";

export interface Pixels {
  width: number;
  height: number;
  /** RGB, 0-255, row by row. */
  rgb: Uint8Array;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf: Buffer): Pixels {
  const bad = (why: string) => new ToolError("PR_ERROR", `Premiere's frame is not a PNG this server reads (${why}).`);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw bad("no PNG signature");
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  const idat: Buffer[] = [];
  for (let i = 8; i + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(i);
    const kind = buf.toString("latin1", i + 4, i + 8);
    const data = buf.subarray(i + 8, i + 8 + len);
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      if (data[12] !== 0) throw bad("interlaced");
    } else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    i += 12 + len;
  }
  const ch = CHANNELS[type];
  if (!ch || (depth !== 8 && depth !== 16)) throw bad(`colour type ${type}, ${depth} bit`);
  const bpp = (ch * depth) / 8;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw bad("truncated");
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const v = row[x];
      cur[x] = f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v;
    }
    const step = depth / 8; // 16 bit: the high byte is enough here
    for (let x = 0; x < width; x++) {
      const o = x * bpp;
      const at = (k: number) => cur[o + k * step];
      const out = (y * width + x) * 3;
      if (ch <= 2) rgb[out] = rgb[out + 1] = rgb[out + 2] = at(0);
      else {
        rgb[out] = at(0);
        rgb[out + 1] = at(1);
        rgb[out + 2] = at(2);
      }
    }
    prev.set(cur);
  }
  return { width, height, rgb };
}
