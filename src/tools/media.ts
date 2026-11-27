// Source media: inspect and change project items (subclips, proxies, relink, interpretation), transcripts, metadata.
import { writeFileSync } from "node:fs";
import { extname } from "node:path";
import * as z from "zod/v4";
import { clean, cues, DEFAULTS, toSrt, toVtt, type Word } from "../captions.ts";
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
        "Premiere's own speech to text (Speech to Text, on this machine). transcribe a clip item (language code from languages), then get its words with start/end in s; pass clip (a timeline clip of that item) to get timeline times too. For captions, use captions after transcribing. import loads a transcript JSON (Adobe's format) onto the item.",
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

  r.tool(
    "captions",
    {
      title: "Captions",
      description:
        "Writes captions (SRT or WebVTT) from a timeline clip's transcript (run transcribe first): clean verbatim by default (no um / uh, stutters or restarts), cues of 1-2 balanced lines, split at sentence ends, pauses, clauses and length, at most 20 characters a second, timed to the words on the sequence's timeline. Premiere's API can't add captions itself: the user drags the file onto the timeline at 00:00 (or imports it), which makes an editable caption track. Returns the file, the cue count and the first cues.",
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId.describe("Timeline clip whose item has a transcript, e.g. \"V1.1\""),
      output: filePath.describe("Absolute path ending in .srt or .vtt"),
      max_chars: z.number().int().min(16).max(80).default(DEFAULTS.maxChars).describe("Characters per line (42 broadcast; 32 for small or vertical frames)"),
      lines: z.union([z.literal(1), z.literal(2)]).default(DEFAULTS.lines),
      max_duration: z.number().min(1).max(15).default(DEFAULTS.maxDuration).describe("Longest cue in s"),
      min_duration: z.number().min(0.3).max(5).default(DEFAULTS.minDuration).describe("Shortest cue in s (when the next leaves room)"),
      gap: z.number().min(0.1).max(5).default(DEFAULTS.gap).describe("A pause this long (s) starts a new cue"),
      clean: z.boolean().default(true).describe("Clean verbatim: drop um / uh, stutters and restarts, full stops mid-thought. false: every word as transcribed"),
    }),
    async (a, signal) => {
      const ext = extname(a.output).toLowerCase();
      if (ext !== ".srt" && ext !== ".vtt") throw new ToolError("BAD_ARGS", "output must end in .srt or .vtt.");
      const output = assertAllowed(a.output, ALLOWED_DIRS);
      const track = a.clip.split(".")[0].toUpperCase();
      const seq = (await r.call("get_sequence", { sequence_id: a.sequence_id, tracks: [track] }, signal)) as { tracks: Array<{ clips: Array<{ id: string; start: number; end: number; item_id?: string }> }> };
      const clip = seq.tracks.flatMap((t) => t.clips).find((c) => c.id.toUpperCase() === a.clip.toUpperCase());
      if (!clip) throw new ToolError("NOT_FOUND", `No clip ${a.clip}.`, "get_sequence lists the clips.");
      if (!clip.item_id) throw new ToolError("BAD_ARGS", `${a.clip} has no media item (a graphic or nested sequence?).`, "Pass the clip of the video or audio that was transcribed.");
      const t = (await r.call("transcribe", { action: "get", item_id: clip.item_id, sequence_id: a.sequence_id, clip: a.clip }, signal)) as {
        language?: string;
        words: Array<{ text: string; timeline?: [number, number]; eos?: boolean }>;
      };
      // Only the words the clip shows, at their timeline times.
      const words: Word[] = t.words
        .filter((w) => w.timeline && w.timeline[0] >= clip.start - 0.01 && w.timeline[0] < clip.end)
        .map((w) => ({ text: w.text, start: w.timeline![0], end: Math.min(w.timeline![1], clip.end), ...(w.eos ? { eos: true } : {}) }));
      if (!words.length) throw new ToolError("NOT_FOUND", `The transcript has no words inside ${a.clip}.`, "Check the clip, or transcribe again (action transcribe, force).");
      const cs = cues(a.clean ? clean(words) : words, { maxChars: a.max_chars, lines: a.lines, maxDuration: a.max_duration, minDuration: a.min_duration, gap: a.gap });
      writeFileSync(output, ext === ".srt" ? toSrt(cs) : toVtt(cs));
      return {
        output,
        ...(t.language ? { language: t.language } : {}),
        cues: cs.length,
        from: cs[0].start,
        to: cs[cs.length - 1].end,
        first: cs.slice(0, 3).map((c) => ({ start: c.start, end: c.end, text: c.lines.join(" / ") })),
        next: "Drag the file onto the timeline at 00:00 (or File > Import, then drag it): Premiere makes a caption track from it.",
      };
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
