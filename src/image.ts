// Several preview frames tiled into one PNG (a contact sheet). An image costs tokens by its pixel count (about
// width x height / 750), and each image block has its own overhead, so 6 frames in one 1280 px sheet cost far less
// than 6 separate 640 px frames. Decodes with src/png.ts and encodes with node:zlib: no image dependency.
import { crc32, deflateSync } from "node:zlib";
import type { Pixels } from "./png.ts";

/** Area-average resample to w x h (only ever used to shrink). */
export function resize(src: Pixels, w: number, h: number): Pixels {
  if (w >= src.width && h >= src.height) return src;
  const out = new Uint8Array(w * h * 3);
  const sx = src.width / w;
  const sy = src.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * src.width + xx) * 3;
          r += src.rgb[i];
          g += src.rgb[i + 1];
          b += src.rgb[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 3;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
    }
  }
  return { width: w, height: h, rgb: out };
}

function chunk(kind: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(kind, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** An 8-bit RGB PNG. */
export function encodePng(img: Pixels): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = img.width * 3;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) raw.set(img.rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); // filter 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The grid a sheet of n frames uses: as square as it can be, wider than tall. */
export function grid(n: number): { cols: number; rows: number } {
  const cols = Math.ceil(Math.sqrt(n));
  return { cols, rows: Math.ceil(n / cols) };
}

/**
 * Frames tiled left to right, then top to bottom, with a 4 px black gap; the whole sheet fits maxEdge on its
 * longest side. Frames of different sizes are each fitted into the first frame's cell.
 */
export function contactSheet(frames: Pixels[], maxEdge: number): Pixels {
  const { cols, rows } = grid(frames.length);
  const gap = 4;
  const fw = frames[0].width;
  const fh = frames[0].height;
  const s = Math.min(1, (maxEdge - gap * (Math.max(cols, rows) - 1)) / Math.max(cols * fw, rows * fh));
  const cw = Math.max(1, Math.round(fw * s));
  const ch = Math.max(1, Math.round(fh * s));
  const W = cols * cw + gap * (cols - 1);
  const H = rows * ch + gap * (rows - 1);
  const rgb = new Uint8Array(W * H * 3);
  frames.forEach((f, k) => {
    const cell = resize(f, cw, ch);
    const ox = (k % cols) * (cw + gap);
    const oy = Math.floor(k / cols) * (ch + gap);
    const w = Math.min(cw, cell.width);
    for (let y = 0; y < Math.min(ch, cell.height); y++) rgb.set(cell.rgb.subarray(y * cell.width * 3, (y * cell.width + w) * 3), ((oy + y) * W + ox) * 3);
  });
  return { width: W, height: H, rgb };
}
