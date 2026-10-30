// Source media: inspect and change project items (subclips, proxies, relink, interpretation), transcripts, metadata.
import * as z from "zod/v4";
import { ALLOWED_DIRS } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipId, itemId, sequenceId } from "./schemas.ts";

const filePath = z.string().min(1).describe("Absolute file path");

export function registerMediaTools(r: ToolRegistry): void {
  r.bridged(
    "get_item",
    {
      title: "Get project item",
      description:
        "Everything about one project item: media path, duration, in/out, offline, proxy, footage interpretation (fps, pixel aspect, alpha, fields), LUTs, multicam, transcript, markers; with metadata: its XMP and project metadata.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Leave out metadata.",
    },
    z.strictObject({ item_id: itemId, metadata: z.boolean().default(false) }),
  );

  r.bridged(
    "edit_media",
    {
      title: "Edit source media",
      description:
        "Changes a clip project item: make a subclip (name + start/end in source s), relink to another file, attach a proxy, take offline, refresh, interpret as another fps or pixel aspect, alpha / field handling (Premiere's codes, as get_item shows), scale to frame size, input LUT, set or clear its in/out.",
    },
    z.strictObject({
      item_id: itemId,
      subclip: z
        .strictObject({
          name: z.string().min(1),
          start: z.number().min(0),
          end: z.number().min(0),
          hard_boundaries: z.boolean().default(false).describe("Can't be trimmed past start/end"),
          video: z.boolean().default(true),
          audio: z.boolean().default(true),
        })
        .optional(),
      relink: filePath.optional().describe("Point the item at this file"),
      proxy: filePath.optional().describe("Attach this file as the proxy"),
      offline: z.boolean().optional().describe("true: take the media offline"),
      refresh: z.boolean().optional().describe("Re-read the media file from disk"),
      fps: z.number().min(1).max(240).optional().describe("Interpret footage at this frame rate"),
      pixel_aspect: z.tuple([z.number().int().min(1), z.number().int().min(1)]).optional().describe("[num, den], e.g. [1,1]"),
      ignore_alpha: z.boolean().optional(),
      invert_alpha: z.boolean().optional(),
      alpha_usage: z.number().int().optional().describe("Premiere's alpha code, as get_item shows it"),
      field_type: z.number().int().optional().describe("Premiere's field code, as get_item shows it (-1: from the file)"),
      remove_pulldown: z.boolean().optional(),
      vr: z
        .strictObject({ layout: z.number().int().optional(), conform: z.number().int().optional(), horizontal_view: z.number().optional(), vertical_view: z.number().optional() })
        .optional()
        .describe("VR interpretation: Premiere's numeric layout / conform codes, field of view in degrees"),
      scale_to_frame: z.boolean().optional().describe("true: scale to the sequence frame size"),
      input_lut: z.string().optional().describe("Input LUT id (get_item shows the embedded one)"),
      in: z.number().min(0).optional().describe("Source in point, s"),
      out: z.number().min(0).optional().describe("Source out point, s"),
      clear_in_out: z.boolean().optional(),
    }),
    (a) => {
      if (a.subclip && a.subclip.end <= a.subclip.start) throw new ToolError("BAD_ARGS", "subclip end must be after start.");
      return {
        ...a,
        ...(a.relink ? { relink: assertAllowed(a.relink, ALLOWED_DIRS) } : {}),
        ...(a.proxy ? { proxy: assertAllowed(a.proxy, ALLOWED_DIRS) } : {}),
      };
    },
  );

  r.bridged(
    "transcribe",
    {
      title: "Transcribe",
      description:
        "Premiere's own speech to text (Speech to Text, on this machine). transcribe a clip item (language code from languages), then get its words with start/end in s; pass clip (a timeline clip of that item) to get timeline times too, for captions. import loads a transcript JSON (Adobe's format) onto the item.",
      timeoutMs: 20 * 60_000,
    },
    z.strictObject({
      action: z.enum(["transcribe", "get", "languages", "import"]).default("get"),
      item_id: itemId.optional(),
      language: z.string().optional().describe('e.g. "en-us"'),
      force: z.boolean().default(false).describe("transcribe again when it has a transcript"),
      sequence_id: sequenceId.optional(),
      clip: clipId.optional().describe("Timeline clip of this item: adds timeline times"),
      json: z.string().optional().describe("Transcript JSON for import"),
      raw: z.boolean().default(false).describe("Return Premiere's JSON as is"),
    }),
    (a) => {
      if (a.action !== "languages" && !a.item_id) throw new ToolError("BAD_ARGS", `${a.action} needs item_id.`);
      if (a.action === "import" && !a.json) throw new ToolError("BAD_ARGS", "import needs json.");
      return a;
    },
  );

  r.bridged(
    "metadata",
    {
      title: "Metadata",
      description:
        "Media metadata: get or set an item's XMP (raw XMP packet) or project metadata, list the Project panel's metadata columns, add a project metadata field, purge the media cache, or read a file's content credentials (C2PA manifest).",
    },
    z.strictObject({
      action: z.enum(["get_xmp", "set_xmp", "get_project", "set_project", "columns", "add_field", "purge_cache", "c2pa"]),
      item_id: itemId.optional(),
      value: z.string().optional().describe("XMP packet or project metadata to write"),
      fields: z.array(z.string()).optional().describe("set_project: the fields the value updates"),
      name: z.string().optional().describe("add_field: field name"),
      label: z.string().optional().describe("add_field: label shown in the Project panel"),
      type: z.enum(["text", "integer", "real", "boolean"]).default("text"),
      path: filePath.optional().describe("c2pa: the file to read"),
      validate: z.boolean().default(false).describe("c2pa: validate the manifest"),
    }),
    (a) => {
      if (["get_xmp", "set_xmp", "get_project", "set_project", "columns"].includes(a.action) && !a.item_id) throw new ToolError("BAD_ARGS", `${a.action} needs item_id.`);
      if ((a.action === "set_xmp" || a.action === "set_project") && a.value === undefined) throw new ToolError("BAD_ARGS", `${a.action} needs value.`);
      if (a.action === "add_field" && !a.name) throw new ToolError("BAD_ARGS", "add_field needs name.");
      if (a.action === "c2pa") {
        if (!a.path) throw new ToolError("BAD_ARGS", "c2pa needs path.");
        return { ...a, path: assertAllowed(a.path, ALLOWED_DIRS) };
      }
      return a;
    },
  );
}
