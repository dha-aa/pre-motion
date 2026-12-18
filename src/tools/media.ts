// Source media: inspect and change project items (subclips, proxies, relink, interpretation), transcripts, metadata.
import { mkdirSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import * as z from "zod/v4";
import { clean, cues, DEFAULTS, toSrt, toVtt, wrap, type Word } from "../captions.ts";
import { ALLOWED_DIRS, TITLES_DIR } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import { charsPerLine, positionY, titlesXml, type Frame, type TitleItem, type TitleStyle } from "../titles.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipId, itemId, rgb, seconds, sequenceId } from "./schemas.ts";

/** A timeline clip's transcript words at their timeline times, only those inside the clip (captions, titles). */
async function clipWords(r: ToolRegistry, sequenceId: string | undefined, clipRef: string, signal: AbortSignal): Promise<{ words: Word[]; language?: string }> {
  const track = clipRef.split(".")[0].toUpperCase();
  const seq = (await r.call("get_sequence", { sequence_id: sequenceId, tracks: [track] }, signal)) as { tracks: Array<{ clips: Array<{ id: string; start: number; end: number; item_id?: string }> }> };
  const clip = seq.tracks.flatMap((t) => t.clips).find((c) => c.id.toUpperCase() === clipRef.toUpperCase());
  if (!clip) throw new ToolError("NOT_FOUND", `No clip ${clipRef}.`, "get_sequence lists the clips.");
  if (!clip.item_id) throw new ToolError("BAD_ARGS", `${clipRef} has no media item (a graphic or nested sequence?).`, "Pass the clip of the video or audio that was transcribed.");
  const t = (await r.call("transcribe", { action: "get", item_id: clip.item_id, sequence_id: sequenceId, clip: clipRef }, signal)) as {
    language?: string;
    words: Array<{ text: string; timeline?: [number, number]; eos?: boolean }>;
  };
  const words: Word[] = t.words
    .filter((w) => w.timeline && w.timeline[0] >= clip.start - 0.01 && w.timeline[0] < clip.end)
    .map((w) => ({ text: w.text, start: w.timeline![0], end: Math.min(w.timeline![1], clip.end), ...(w.eos ? { eos: true } : {}) }));
  if (!words.length) throw new ToolError("NOT_FOUND", `The transcript has no words inside ${clipRef}.`, "Check the clip, or transcribe again (action transcribe, force).");
  return { words, ...(t.language ? { language: t.language } : {}) };
}

const POSITIONS = ["top", "middle", "bottom", "lower_third"] as const;
const titleStyle = {
  font: z.string().min(1).max(100).optional().describe('PostScript font name (default Helvetica-Bold); it must have the text\'s script, e.g. "NotoSansMalayalam-Bold"'),
  size: z.number().min(1).max(40).optional().describe("Font size, % of the frame's short side (default: titles 12, captions 5)"),
  color: rgb.optional().describe("[r,g,b] 0-1 (default white)"),
  position: z.enum(POSITIONS).optional().describe("Default: titles middle, captions bottom (above vertical apps' UI)"),
  y: z.number().min(0.05).max(0.95).optional().describe("Instead of position: the last line's baseline, 0 top to 1 bottom of the frame"),
};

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
      const t = await clipWords(r, a.sequence_id, a.clip, signal);
      const words = t.words;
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

  r.tool(
    "titles",
    {
      title: "Titles and burned-in captions",
      description:
        "Text on the picture with any words, font, size and colour (any script, with a font that has it): titles from lines, or captions from a clip's transcript (run transcribe first; cues as the captions tool makes them, sized to the frame). Premiere's API can't set a title's text, so this writes them as an FCP XML that Premiere imports as native text graphics in a new sequence, nested on a new track above everything (place false: only the sequence). Text is centred; the user can still edit it in Premiere. Returns the sequence's item id, the placed clip and the lines.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      lines: z
        .array(z.strictObject({ text: z.string().min(1).max(500), start: seconds, end: seconds, ...titleStyle }))
        .min(1)
        .max(500)
        .optional()
        .describe("Titles: each text with its times (long text wraps to 2 lines; a newline breaks it)"),
      from_clip: clipId.optional().describe("Captions from this timeline clip's transcript instead of lines"),
      ...titleStyle,
      lines_per_caption: z.union([z.literal(1), z.literal(2)]).default(2).describe("from_clip: lines a caption may have"),
      clean: z.boolean().default(true).describe("from_clip: drop um / uh, stutters and restarts"),
      name: z.string().min(1).max(100).optional().describe('Name of the sequence made (default "Titles" / "Captions")'),
      place: z.boolean().default(true).describe("Nest it on a new top track of the sequence (false: only make the sequence)"),
    }),
    async (a, signal) => {
      if (!!a.lines === !!a.from_clip) throw new ToolError("BAD_ARGS", "Pass lines or from_clip.", 'Titles: lines [{text, start, end}]. Captions: from_clip "V1.1" (transcribed).');
      const kind = a.from_clip ? "captions" : "titles";
      const seq = (await r.call("get_sequence", { sequence_id: a.sequence_id }, signal)) as {
        id: string;
        name: string;
        width: number;
        height: number;
        fps: number;
        tracks: Array<{ id: string; clips: unknown[] }>;
      };
      const f: Frame = { width: seq.width, height: seq.height, fps: seq.fps };
      const styleOf = (o: Partial<Record<keyof typeof titleStyle, unknown>>, lines: number): TitleStyle => {
        const size = (o.size ?? a.size ?? (kind === "captions" ? 5 : 12)) as number;
        const position = (o.position ?? a.position ?? (kind === "captions" ? "bottom" : "middle")) as (typeof POSITIONS)[number];
        return {
          font: (o.font ?? a.font ?? "Helvetica-Bold") as string,
          size,
          color: (o.color ?? a.color ?? [1, 1, 1]) as [number, number, number],
          y: (o.y ?? a.y ?? positionY(position, kind, f, lines, size)) as number,
        };
      };
      const items: TitleItem[] = [];
      let language: string | undefined;
      if (a.lines) {
        for (const l of a.lines) {
          if (l.end <= l.start) throw new ToolError("BAD_ARGS", `"${l.text.slice(0, 30)}": end must be after start.`);
          const size = l.size ?? a.size ?? 12;
          const max = charsPerLine(size, f);
          const lines = l.text.split(/\r?\n/).flatMap((p) => (p.length > max ? wrap(p, max, 2) : [p])).filter((p) => p.trim());
          items.push({ lines, start: l.start, end: l.end, style: styleOf(l, lines.length) });
        }
      } else {
        const t = await clipWords(r, a.sequence_id, a.from_clip!, signal);
        language = t.language;
        const size = a.size ?? 5;
        const cs = cues(a.clean ? clean(t.words) : t.words, { ...DEFAULTS, maxChars: charsPerLine(size, f), lines: a.lines_per_caption });
        for (const c of cs) items.push({ lines: c.lines, start: c.start, end: c.end, style: styleOf({}, c.lines.length) });
      }
      const name = a.name ?? `${kind === "captions" ? "Captions" : "Titles"} - ${seq.name}`;
      mkdirSync(TITLES_DIR, { recursive: true });
      const file = join(TITLES_DIR, `${name.replace(/[^\w.-]+/g, "_")}-${Date.now()}.xml`);
      writeFileSync(file, titlesXml(name, f, items));
      const imp = (await r.call("import_media", { paths: [file] }, signal)) as { items: Array<{ id: string; name: string; kind: string }> };
      const made = imp.items.find((i) => i.kind === "sequence");
      if (!made) throw new ToolError("PR_ERROR", "Premiere did not make a sequence from the titles.", `Import ${file} by hand (File > Import) to see Premiere's message.`);
      const out: Record<string, unknown> = {
        sequence_item: made.id,
        name: made.name,
        ...(language ? { language } : {}),
        count: items.length,
        from: items[0].start,
        to: items[items.length - 1].end,
        first: items.slice(0, 3).map((i) => ({ start: i.start, end: i.end, text: i.lines.join(" / ") })),
      };
      if (!a.place) return out;
      // a new track above every track with clips, so nothing is covered by the overwrite
      const used = seq.tracks.filter((t) => t.id.startsWith("V") && t.clips.length).map((t) => Number(t.id.slice(1)));
      const audio = seq.tracks.filter((t) => t.id.startsWith("A")).length;
      const track = `V${used.length ? Math.max(...used) + 1 : 1}`;
      const placed = (await r.call("place_clip", { sequence_id: seq.id, item_id: made.id, time: 0, video_track: track, audio_track: `A${audio + 1}` }, signal)) as { placed: string[] };
      return { ...out, placed: placed.placed, track, next: "preview_frame at a few of the times to check size and placement; set_param on the placed clip (Motion Scale / Position) moves or scales all of it." };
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
