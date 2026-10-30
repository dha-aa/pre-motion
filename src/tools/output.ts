// What comes out of Premiere: frames to look at, rendered files.
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/v4";
import { ALLOWED_DIRS, EXPORT_TIMEOUT_MS, TEMP_DIR } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import { WithImages, type ToolRegistry } from "./registry.ts";
import { seconds, sequenceId } from "./schemas.ts";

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

export function registerOutputTools(r: ToolRegistry): void {
  r.tool(
    "preview_frame",
    {
      title: "Preview frames",
      description:
        "PNG frames of a sequence as rendered, at one or several timeline times (default: the playhead), to check framing, text and cuts. Costs tokens: keep width small and times few.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      times: z.array(seconds).min(1).max(9).optional(),
      width: z.number().int().min(64).max(1920).default(640).describe("Width in px (height keeps the aspect)"),
    }),
    async (a, signal) => {
      const dir = join(TEMP_DIR, "frames-" + randomBytes(4).toString("hex"));
      mkdirSync(dir, { recursive: true });
      try {
        const res = (await r.call("preview_frame", { ...a, dir }, signal)) as { frames: Array<{ time: number; file: string }>; [k: string]: unknown };
        const images = [];
        for (const f of res.frames) {
          const path = join(dir, f.file);
          await waitForFile(path, 15_000);
          images.push({ data: readFileSync(path).toString("base64"), mimeType: "image/png" });
        }
        const { frames, ...info } = res;
        return new WithImages({ ...info, times: frames.map((f) => f.time) }, images);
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
        "Renders a sequence to a file with an export preset (.epr, find_presets kind export: e.g. H264 Match Source). now: Premiere renders it and the call waits; queue: sends it to Media Encoder's queue and returns (start_queue starts encoding).",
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
    }),
    async (a, signal) => {
      const args = { ...a, output: assertAllowed(a.output, ALLOWED_DIRS), preset: assertAllowed(a.preset, ALLOWED_DIRS) };
      const res = (await r.call("export_sequence", args, signal, EXPORT_TIMEOUT_MS)) as Record<string, unknown>;
      if (a.mode === "queue") return res;
      // Premiere may render in the background after the call returns: the file is done when it stops growing.
      const bytes = await waitForFile(args.output, EXPORT_TIMEOUT_MS, 3_000, signal);
      return { ...res, bytes };
    },
  );
}
