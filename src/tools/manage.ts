// Projects and sequences as wholes, selection, scene detection, encoding and interchange, Source Monitor,
// properties, app settings and events.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod/v4";
import { ALLOWED_DIRS, EXPORT_TIMEOUT_MS } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipIds, itemId, seconds, sequenceId } from "./schemas.ts";

const filePath = z.string().min(1).describe("Absolute file path");
const allowed = (p: string) => assertAllowed(p, ALLOWED_DIRS);

/**
 * Whether two paths name the same file: symlinks resolved (macOS's temp folder /var is /private/var, and Premiere
 * reports the resolved path: seen live) and, through the file system, letter case where it doesn't matter.
 */
export function samePath(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

export function registerManageTools(r: ToolRegistry): void {
  r.bridged(
    "new_project",
    { title: "New project", description: "Creates a .prproj at path and makes it the active project (the open one stays open).", destructive: false },
    z.strictObject({ path: filePath.describe("Absolute path of the new .prproj") }),
    (a) => {
      if (!/\.prproj$/i.test(a.path)) throw new ToolError("BAD_ARGS", "The path must end in .prproj.");
      return { path: allowed(a.path) };
    },
  );

  r.tool(
    "close_project",
    {
      title: "Close project",
      description:
        "Closes the active project, only if it is the one at path (the user may have switched projects). Unsaved changes are kept only with save: true; discard: true closes without saving (they are lost).",
    },
    z.strictObject({
      path: filePath.describe("The .prproj expected to be active: nothing closes if another one is"),
      save: z.boolean().default(false),
      discard: z.boolean().default(false),
    }),
    async (a, signal) => {
      if (a.save === a.discard) throw new ToolError("BAD_ARGS", "Pass save: true or discard: true.", "Closing would otherwise lose unsaved work silently.");
      // Checked right before closing: the active project is whichever the user last clicked, not the one a model
      // opened (a discard once closed the wrong project).
      const active = (await r.call("get_project", { depth: 0 }, signal)) as { path?: string };
      if (!active.path || !samePath(active.path, a.path)) {
        throw new ToolError("BAD_ARGS", `Not closed: the active project is ${active.path}, not ${a.path}.`, "Ask the user which project to close, or open_project the one to close first.");
      }
      return r.call("close_project", { save: a.save, discard: a.discard }, signal);
    },
  );

  r.bridged(
    "import_from",
    {
      title: "Import from project",
      description: "Imports sequences from another .prproj (by id, or all), or compositions from an After Effects .aep (by name, or all) as dynamically linked clips.",
      destructive: false,
    },
    z.strictObject({
      kind: z.enum(["sequences", "ae_comps"]),
      path: filePath.describe("The .prproj or .aep"),
      names: z.array(z.string().min(1)).optional().describe("Sequence ids or comp names (default: all)"),
      bin_id: itemId.optional().describe("Target bin for comps"),
    }),
    (a) => ({ ...a, path: allowed(a.path) }),
  );

  r.bridged(
    "duplicate_sequence",
    { title: "Duplicate sequence", description: "Copies a sequence (as Premiere's Duplicate), optionally renamed. Returns the copy.", destructive: false },
    z.strictObject({ sequence_id: sequenceId.optional(), name: z.string().min(1).optional() }),
  );

  r.bridged(
    "subsequence",
    {
      title: "Subsequence",
      description: "Makes a new sequence from the part of a sequence between from and to (its in/out are set there first), like Make Subsequence.",
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      from: seconds,
      to: seconds,
      name: z.string().min(1).optional(),
      all_tracks: z.boolean().default(true).describe("false: only the targeted tracks"),
    }),
    (a) => {
      if (a.to <= a.from) throw new ToolError("BAD_ARGS", "to must be after from.");
      return a;
    },
  );

  r.bridged(
    "selection",
    {
      title: "Selection",
      description: "Reads what is selected in the timeline and the Project panel; select sets the timeline selection to these clips, clear empties it.",
      idempotent: true,
    },
    z.strictObject({ sequence_id: sequenceId.optional(), select: clipIds.optional(), clear: z.boolean().optional() }),
  );

  r.bridged(
    "detect_scenes",
    {
      title: "Scene edit detection",
      description: "Premiere's Scene Edit Detection on clips: cut them at every shot change, add markers there, or make a subclip per shot. Runs in the background; check get_sequence after.",
    },
    z.strictObject({ sequence_id: sequenceId.optional(), clips: clipIds, action: z.enum(["cut", "markers", "subclips"]).default("cut") }),
  );

  r.tool(
    "encode",
    {
      title: "Encode in Media Encoder",
      description:
        "Queues a file or a project item in Adobe Media Encoder with an .epr preset (optionally only in..out of a file), and starts the queue unless start is false. Returns when queued; the file appears when AME is done.",
      destructive: false,
    },
    z.strictObject({
      path: filePath.optional().describe("A media file to encode"),
      item_id: itemId.optional().describe("Or a clip project item"),
      output: filePath.describe("Output file path"),
      preset: filePath.describe("An .epr preset (find_presets)"),
      in: z.number().min(0).optional(),
      out: z.number().min(0).optional(),
      start: z.boolean().default(true),
    }),
    async (a, signal) => {
      if ((a.path === undefined) === (a.item_id === undefined)) throw new ToolError("BAD_ARGS", "Pass path or item_id.");
      const args = { ...a, output: allowed(a.output), preset: allowed(a.preset), ...(a.path ? { path: allowed(a.path) } : {}) };
      return r.call("encode", args, signal);
    },
  );

  r.bridged(
    "export_timeline",
    {
      title: "Export timeline",
      description: "Writes a sequence as an edit decision file for another app: AAF (Pro Tools, Avid), Final Cut Pro XML, or OpenTimelineIO.",
      destructive: false,
      timeoutMs: EXPORT_TIMEOUT_MS,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      format: z.enum(["aaf", "fcpxml", "otio"]),
      output: filePath,
      aaf: z
        .strictObject({
          embed_audio: z.boolean().optional(),
          mixdown_video: z.boolean().optional(),
          handle_frames: z.number().int().min(0).optional(),
          trim_sources: z.boolean().optional(),
          sample_rate: z.number().int().optional(),
          bits_per_sample: z.number().int().optional(),
          audio_format: z.enum(["wav", "aiff"]).optional(),
          render_audio_effects: z.boolean().optional(),
          mono: z.boolean().optional(),
        })
        .optional(),
    }),
    (a) => ({ ...a, output: allowed(a.output) }),
  );

  r.bridged(
    "source_monitor",
    {
      title: "Source Monitor",
      description: "Opens a project item or a file in the Source Monitor, moves its playhead, plays it, or closes it; returns what is open and where.",
    },
    z.strictObject({
      open_item: itemId.optional(),
      open_path: filePath.optional(),
      position: z.number().min(0).optional().describe("Seconds"),
      play: z.number().optional().describe("Speed, e.g. 1 (0: stop)"),
      close: z.enum(["current", "all"]).optional(),
    }),
    (a) => (a.open_path ? { ...a, open_path: allowed(a.open_path) } : a),
  );

  r.bridged(
    "properties",
    {
      title: "Properties",
      description: "Named values stored in the project or a sequence (for notes and state that should travel with the project): get, set, clear.",
    },
    z.strictObject({
      owner: z.enum(["project", "sequence"]).default("project"),
      sequence_id: sequenceId.optional(),
      get: z.array(z.string().min(1)).optional(),
      set: z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean()])).optional(),
      clear: z.array(z.string().min(1)).optional(),
      persistent: z.boolean().default(true).describe("false: kept only for this session"),
    }),
  );

  r.bridged(
    "app_settings",
    {
      title: "App settings",
      description:
        "Premiere and project settings: preferences (auto peak files, import workspace, start screen), the project's scratch disks and ingest, graphics white level, and whether After Effects / Media Encoder are installed. Without changes it reads them all.",
    },
    z.strictObject({
      preferences: z
        .strictObject({ auto_peak_generation: z.boolean().optional(), import_workspace: z.boolean().optional(), show_quickstart_dialog: z.boolean().optional() })
        .optional(),
      // An object of optional keys: zod 4's record with enum keys would demand every folder.
      scratch_disks: z
        .strictObject(Object.fromEntries(["capture", "audio_preview", "video_preview", "auto_save", "ccl_libraries", "capsule_media"].map((k) => [k, z.enum(["same_as_project", "my_documents"]).optional()])))
        .optional(),
      ingest: z.boolean().optional().describe("Turn the project's ingest on or off"),
      pause_growing: z.boolean().optional().describe("Stop (true) or resume refreshing media still being recorded"),
    }),
  );

  r.tool(
    "watch_events",
    {
      title: "Watch events",
      description:
        "Premiere events: project opened / closed / changed / activated / Project panel selection, sequence activated / closed / selection, render queued / progress / done / error (Media Encoder), import and export finished. start begins collecting and returns at once (run an export or encode, then read with the watch_id); listen waits seconds for what the user does by hand (it holds other tools back meanwhile).",
      readOnly: true,
    },
    z.strictObject({
      action: z.enum(["listen", "start", "read"]).default("listen"),
      events: z
        .array(z.enum(["project", "selection", "sequence", "render", "import", "export"]))
        .min(1)
        .default(["project", "sequence", "render"]),
      seconds: z.number().min(1).max(50).default(15).describe("listen: how long (under the client's request timeout)"),
      watch_id: z.string().optional().describe("read: the id start returned"),
      stop: z.boolean().default(true).describe("read: stop collecting afterwards"),
    }),
    async (a, signal) => {
      if (a.action === "read" && !a.watch_id) throw new ToolError("BAD_ARGS", "read needs the watch_id that start returned.");
      return r.call("watch_events", a, signal, a.action === "listen" ? (a.seconds + 10) * 1000 : undefined);
    },
  );
}
