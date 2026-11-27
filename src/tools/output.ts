// What comes out of Premiere: frames to look at, rendered files.
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/v4";
import { ALLOWED_DIRS, EXPORT_TIMEOUT_MS, TEMP_DIR } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import { checkMedia, deliver, findFfmpeg } from "../check.ts";
import { contactSheet, encodePng, grid } from "../image.ts";
import { decodePng, type Pixels } from "../png.ts";
import { measure, toMatch } from "../scopes.ts";
import { WithImages, type ToolRegistry } from "./registry.ts";
import { clipId, seconds, sequenceId } from "./schemas.ts";

/** Waits for a file Premiere writes in the background to appear and stop growing for stableMs. */
export async function waitForFile(path: string, ms: number, stableMs = 200, signal?: AbortSignal): Promise<number> {
  const end = Date.now() + ms;
  let last = -1;
  let since = 0;
  while (Date.now() < end && !signal?.aborted) {
    let size = -1;
    try {
      size = statSync(path).size;
    } catch {
      // not there yet
    }
    if (size !== last) {
      last = size;
      since = Date.now();
    } else if (size > 0 && Date.now() - since >= stableMs) return size;
    await sleep(100);
  }
  throw new ToolError("TIMEOUT", `Premiere did not write ${path} in ${Math.round(ms / 1000)} s.`, "Premiere may still be working (check its export progress), or the time or output is wrong.");
}

/** Longest side of a contact sheet: about 1,300 tokens for a 16:9 sheet. */
const SHEET_EDGE = 1280;

export function registerOutputTools(r: ToolRegistry): void {
  r.tool(
    "preview_frame",
    {
      title: "Preview frames",
      description:
        "PNG frames of a sequence as rendered, at one or several timeline times (default: the playhead), to check framing, text and cuts. Several times come back as one tiled image (left to right, then down; sheet: false for one image each), far cheaper than separate frames.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      times: z.array(seconds).min(1).max(9).optional(),
      width: z.number().int().min(64).max(1920).default(640).describe("Width of each frame in px (height keeps the aspect)"),
      sheet: z.boolean().default(true).describe("Several times: tile them into one image (fits 1280 px)"),
    }),
    async (a, signal) => {
      const dir = join(TEMP_DIR, "frames-" + randomBytes(4).toString("hex"));
      mkdirSync(dir, { recursive: true });
      try {
        const { sheet, ...args } = a;
        const res = (await r.call("preview_frame", { ...args, dir }, signal)) as { frames: Array<{ time: number; file: string }>; [k: string]: unknown };
        const pngs: Buffer[] = [];
        for (const f of res.frames) {
          const path = join(dir, f.file);
          await waitForFile(path, 15_000);
          pngs.push(readFileSync(path));
        }
        const { frames, ...info } = res;
        const times = frames.map((f) => f.time);
        if (sheet && pngs.length > 1) {
          const tiled = encodePng(contactSheet(pngs.map(decodePng), SHEET_EDGE));
          return new WithImages({ ...info, times, sheet: grid(pngs.length) }, [{ data: tiled.toString("base64"), mimeType: "image/png" }]);
        }
        return new WithImages({ ...info, times }, pngs.map((b) => ({ data: b.toString("base64"), mimeType: "image/png" })));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  r.tool(
    "measure_frames",
    {
      title: "Measure frames",
      description:
        "Lumetri-scope numbers for rendered frames, without images (cheap): luma p5/p50/p95 (exposure), mean RGB, saturation, clipped / crushed share, and neutral = red and blue relative to green on near-grey pixels (white balance; 1,1 is neutral). Per clip (samples spread over each) or per time. With reference: match = what each clip needs to look like it (exposure in stops for grade; shadows / highlights as luma changes; saturation as a ratio; white_balance warmer or cooler). Measures the whole render (every track). Shots of different things differ naturally (a bright field vs a dark sky): match like with like through region, and treat match as a starting point.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: z.array(clipId).min(1).max(16).optional().describe("Video clips to measure, e.g. [\"V1.1\",\"V1.2\"]"),
      times: z.array(seconds).min(1).max(24).optional().describe("Or these timeline times, each on its own"),
      samples: z.number().int().min(1).max(8).default(3).describe("Frames per clip, spread over it"),
      reference: clipId.optional().describe("Clip to match the others to (measured too)"),
      region: z
        .tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0.01).max(1), z.number().min(0.01).max(1)])
        .optional()
        .describe("Only [x, y, width, height] of the frame, 0-1 from the top left (e.g. the sky, a face, a white wall)"),
      width: z.number().int().min(64).max(640).default(320).describe("Analysis width in px"),
    }),
    async (a, signal) => {
      if (a.clips && a.times) throw new ToolError("BAD_ARGS", "Pass clips or times, not both.");
      if (a.reference && !a.clips) throw new ToolError("BAD_ARGS", "reference needs clips.", 'e.g. clips ["V1.2","V1.3"], reference "V1.1".');
      const groups: Array<{ key: string; times: number[] }> = [];
      if (a.clips) {
        const ids = [...new Set([...(a.reference ? [a.reference] : []), ...a.clips].map((c) => c.toUpperCase()))];
        if (ids.some((c) => !c.startsWith("V"))) throw new ToolError("BAD_ARGS", "Only video clips have frames.", "Use V clips.");
        const seq = (await r.call("get_sequence", { sequence_id: a.sequence_id, tracks: [...new Set(ids.map((c) => c.split(".")[0]))] }, signal)) as {
          tracks: Array<{ clips: Array<{ id: string; start: number; end: number }> }>;
        };
        const all = new Map(seq.tracks.flatMap((t) => t.clips).map((c) => [c.id.toUpperCase(), c]));
        for (const id of ids) {
          const c = all.get(id);
          if (!c) throw new ToolError("NOT_FOUND", `No clip ${id}.`, "get_sequence lists the clips.");
          const n = a.samples;
          groups.push({ key: id, times: Array.from({ length: n }, (_, i) => Math.round((c.start + ((i + 0.5) / n) * (c.end - c.start)) * 1000) / 1000) });
        }
      } else if (a.times) for (const t of a.times) groups.push({ key: String(t), times: [t] });
      const times = groups.flatMap((g) => g.times);
      const dir = join(TEMP_DIR, "measure-" + randomBytes(4).toString("hex"));
      mkdirSync(dir, { recursive: true });
      try {
        const res = (await r.call("preview_frame", { sequence_id: a.sequence_id, times: times.length ? times : undefined, width: a.width, dir }, signal)) as {
          sequence: string;
          frames: Array<{ time: number; file: string }>;
        };
        const pixels: Pixels[] = [];
        for (const f of res.frames) {
          const path = join(dir, f.file);
          await waitForFile(path, 15_000);
          pixels.push(decodePng(readFileSync(path)));
        }
        if (!groups.length) return { sequence: res.sequence, frames: [{ time: res.frames[0].time, ...measure(pixels, a.region) }] };
        let at = 0;
        const scopes = groups.map((g) => {
          const mine = pixels.slice(at, (at += g.times.length));
          return { key: g.key, times: res.frames.slice(at - g.times.length, at).map((f) => f.time), scope: measure(mine, a.region) };
        });
        const ref = a.reference ? scopes.find((s) => s.key === a.reference!.toUpperCase())!.scope : undefined;
        if (!a.clips) return { sequence: res.sequence, frames: scopes.map((s) => ({ time: s.times[0], ...s.scope })) };
        return {
          sequence: res.sequence,
          ...(a.region ? { region: a.region } : {}),
          clips: scopes.map((s) => ({
            clip: s.key,
            times: s.times,
            ...s.scope,
            ...(ref && s.key !== a.reference!.toUpperCase() ? { match: toMatch(s.scope, ref) } : {}),
            ...(ref && s.key === a.reference!.toUpperCase() ? { reference: true } : {}),
          })),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  r.tool(
    "export_sequence",
    {
      title: "Export sequence",
      description:
        "Renders a sequence to a file with an export preset (.epr, find_presets kind export: e.g. H264 Match Source). now: Premiere renders it and the call waits, then the file is checked (ffmpeg): black, frozen or silent stretches, loudness, length against the sequence. deliver also writes a ready-to-post H.264 MP4 at loudness LUFS (-14 for social) next to it. queue: sends it to Media Encoder's queue and returns (start_queue starts encoding; check_export the file when it's done).",
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      output: z.string().min(1).describe("Absolute output path, with the preset's extension (.mp4 for H264)"),
      preset: z.string().min(1).describe("Absolute path of an .epr preset"),
      mode: z.enum(["now", "queue"]).default("now"),
      range: z.enum(["all", "in_out"]).default("all").describe("in_out: between the sequence's in and out points"),
      start_queue: z.boolean().default(false).describe("With queue: start Media Encoder's queue too"),
      xmp: z.enum(["embedded", "sidecar", "both", "none"]).optional().describe("Write XMP metadata into the file and/or a sidecar"),
      check: z.boolean().default(true).describe("now: check the file after (needs ffmpeg; skipped without it)"),
      deliver: z.boolean().default(false).describe("now: also write a ready-to-post MP4 at loudness (needs ffmpeg)"),
      deliver_to: z.string().min(1).optional().describe("Where the delivery MP4 goes (default: next to output, -social.mp4)"),
      loudness: z.number().min(-30).max(-8).default(-14).describe("Delivery loudness, LUFS (-14 social, -16 podcasts, -23 broadcast)"),
    }),
    async (a, signal) => {
      const { check, deliver: wantDeliver, deliver_to, loudness, ...rest } = a;
      const args = { ...rest, output: assertAllowed(a.output, ALLOWED_DIRS), preset: assertAllowed(a.preset, ALLOWED_DIRS) };
      const ff = a.mode === "now" && (check || wantDeliver) ? findFfmpeg() : null;
      if (wantDeliver && a.mode === "now" && !ff) throw new ToolError("UNSUPPORTED", "deliver needs ffmpeg, which was not found.", "Install it (brew install ffmpeg), or set PRE_MOTION_FFMPEG to its path.");
      const deliverTo = wantDeliver ? assertAllowed(deliver_to ?? args.output.replace(/(\.[^./\\]+)?$/, "-social.mp4"), ALLOWED_DIRS) : undefined;
      if (deliverTo && deliverTo === args.output) throw new ToolError("BAD_ARGS", "deliver_to is the export itself.", "Pass another path.");
      // how long the file should run, for the length check
      let expected: number | undefined;
      if (a.mode === "now" && check && ff) {
        const seq = (await r.call("get_sequence", { sequence_id: a.sequence_id, tracks: [] }, signal)) as { duration: number; in_out?: [number, number] };
        expected = a.range === "in_out" && seq.in_out ? seq.in_out[1] - seq.in_out[0] : seq.duration;
      }
      const res = (await r.call("export_sequence", args, signal, EXPORT_TIMEOUT_MS)) as Record<string, unknown>;
      if (a.mode === "queue") return res;
      // Premiere may render in the background after the call returns: the file is done when it stops growing.
      const bytes = await waitForFile(args.output, EXPORT_TIMEOUT_MS, 3_000, signal);
      const out: Record<string, unknown> = { ...res, bytes };
      if (!ff) {
        if (check) out.check = { skipped: "ffmpeg not found: install it (brew install ffmpeg) or set PRE_MOTION_FFMPEG to check exports" };
        return out;
      }
      if (deliverTo) {
        const d = await deliver(ff, args.output, deliverTo, loudness, signal);
        if (!d.ok) throw new ToolError("PR_ERROR", `The export is written (${args.output}), but encoding the delivery MP4 failed: ${d.message ?? "ffmpeg error"}.`, "Check the export plays; try deliver again with another deliver_to.");
        out.delivered = { path: deliverTo, loudness };
      }
      if (check) out.check = await checkMedia(ff, deliverTo ?? args.output, expected, signal);
      return out;
    },
  );

  r.tool(
    "check_export",
    {
      title: "Check export",
      description:
        "Checks a rendered file (an export, a Media Encoder job, any video or audio) the way an editor would scrub it, without images: black, frozen and silent stretches, integrated loudness and true peak, loudness per second, and its length against expected. Plain-words issues first. Needs ffmpeg.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      path: z.string().min(1).describe("Absolute path of the file"),
      expected: z.number().min(0).optional().describe("How long it should run, s (e.g. the sequence's duration)"),
    }),
    async (a, signal) => {
      const path = assertAllowed(a.path, ALLOWED_DIRS);
      const ff = findFfmpeg();
      if (!ff) throw new ToolError("UNSUPPORTED", "check_export needs ffmpeg, which was not found.", "Install it (brew install ffmpeg), or set PRE_MOTION_FFMPEG to its path.");
      try {
        statSync(path);
      } catch {
        throw new ToolError("NOT_FOUND", `No file at ${path}.`, "A queued encode writes it when Media Encoder finishes: watch_events start / read, or check again later.");
      }
      return { path, ...(await checkMedia(ff, path, a.expected, signal)) };
    },
  );
}
