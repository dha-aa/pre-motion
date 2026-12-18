// The project: inspect, import, bins, open and save, presets on disk.
import { readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import * as z from "zod/v4";
import { ALLOWED_DIRS, PREMIERE_PREFS_CHECK, PRESET_DIRS } from "../config.ts";
import { assertAllowed } from "../sandbox.ts";
import type { ToolRegistry } from "./registry.ts";
import { itemId, LABELS } from "./schemas.ts";
import { guideState } from "../guide.ts";
import { mediaIntelligenceOn } from "../premiere-prefs.ts";
import { knownUpdate } from "../update.ts";

/** Said once a session, on the first get_project, when a newer release is known (src/update.ts). */
let toldUpdate = false;

/** Said once a session, on the first get_project, while Media Intelligence is on. */
let toldMediaIntelligence = false;
const MEDIA_INTELLIGENCE_NOTE =
  "Premiere's Media Intelligence (visual search) is on: after an import it analyses the new clips in the background, and meanwhile Premiere refuses changes for up to ~30 s at a time. pre-motion is patient meanwhile (waits up to ~30 s a change, 120 s a call; results say waited); it ends by itself. Import first and edit a little later when you can; don't retry a slow call at once.";

const projectPath = z.string().min(1).describe("Absolute path of a .prproj file");

/** AME keeps presets in folders named by two hex FourCCs (format_codec, e.g. 4E49434B_48323634 = NICK_H264). */
function formatOf(dir: string): string | undefined {
  const m = /^([0-9a-f]{8})_([0-9a-f]{8})$/i.exec(basename(dir));
  if (!m) return undefined;
  const ascii = Buffer.from(m[2], "hex").toString("latin1").replace(/[^\x20-\x7e]/g, "").trim();
  return ascii || undefined;
}

interface Preset {
  name: string;
  kind: "export" | "sequence" | "mogrt";
  path: string;
  format?: string;
}

const KINDS: Record<string, Preset["kind"]> = { ".epr": "export", ".sqpreset": "sequence", ".mogrt": "mogrt" };

/** Preset files under the preset folders, depth-limited (the Adobe folder in Documents is deep). */
export function findPresets(dirs: string[], maxDepth = 6): Preset[] {
  const out: Preset[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      const kind = KINDS[extname(n).toLowerCase()];
      if (kind) {
        const preset: Preset = { name: basename(n, extname(n)), kind, path: p };
        const format = kind === "export" ? formatOf(dir) : undefined;
        if (format) preset.format = format;
        out.push(preset);
      } else if (depth < maxDepth) {
        try {
          if (statSync(p).isDirectory()) walk(p, depth + 1);
        } catch {
          // unreadable entry
        }
      }
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

export function registerProjectTools(r: ToolRegistry): void {
  r.bridged(
    "get_project",
    {
      title: "Get project",
      description:
        "The open project: name, path, its sequences (id, name, which is active) and the bin tree of project items (id, name, kind, media path, duration in s). Start here.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "The bin tree is too large: pass bin_id, depth or a smaller max_items.",
    },
    z.strictObject({
      bin_id: itemId.optional().describe("List only this bin's contents"),
      depth: z.number().int().min(0).max(20).default(3).describe("Bin levels to list (0: sequences only)"),
      max_items: z.number().int().min(1).max(2000).default(200).describe("Stop listing items after this many (the rest are counted)"),
      media_path: z.string().min(1).optional().describe("Find the items whose media path contains this text instead"),
    }),
    (a) => a,
    // Until the model has read the guide, point it there (Claude Code shows only tool names until one is loaded).
    (res) => {
      if (!res || typeof res !== "object") return res;
      let out = res as Record<string, unknown>;
      if (!guideState.read) out = { ...out, guide: "Call guide first: which tool does each job, with checked examples (no Premiere needed)." };
      const update = toldUpdate ? null : knownUpdate();
      if (update?.update_available) {
        toldUpdate = true;
        out = { ...out, update: `pre-motion ${update.latest} is out (this is ${update.current}). Tell the user once: ${update.how}.` };
      }
      if (!toldMediaIntelligence && PREMIERE_PREFS_CHECK && mediaIntelligenceOn()) {
        toldMediaIntelligence = true;
        out = { ...out, premiere_settings: MEDIA_INTELLIGENCE_NOTE };
      }
      return out;
    },
  );

  r.bridged(
    "import_media",
    {
      title: "Import media",
      description: "Imports files (video, audio, images, .aep, .psd) into the project, into a bin or the root. Returns the new project items.",
      destructive: false,
    },
    z.strictObject({
      paths: z.array(z.string().min(1)).min(1).max(500).describe("Absolute file paths"),
      bin_id: itemId.optional().describe("Target bin (default: root)"),
      image_sequence: z.boolean().default(false).describe("Import numbered stills as one clip"),
    }),
    (a) => ({ ...a, paths: a.paths.map((p) => assertAllowed(p, ALLOWED_DIRS)) }),
  );

  r.bridged(
    "create_bin",
    { title: "Create bin", description: "Creates a bin (folder) in the project panel, or a search (smart) bin that shows the items matching query.", destructive: false },
    z.strictObject({
      name: z.string().min(1),
      parent_id: itemId.optional().describe("Parent bin (default: root)"),
      query: z.string().min(1).optional().describe("Makes a search bin with this query"),
    }),
  );

  r.bridged(
    "edit_item",
    {
      title: "Edit project item",
      description:
        "Renames a project item (clip, bin or sequence), moves it into a bin, sets its label colour, or deletes it (a sequence is deleted with its timeline; media used in a sequence stays on the timeline offline).",
    },
    z.strictObject({
      item_id: itemId,
      name: z.string().min(1).optional(),
      move_to: itemId.optional().describe("Target bin id"),
      label: z.enum(LABELS).optional(),
      delete: z.boolean().optional(),
    }),
  );

  r.bridged(
    "open_project",
    { title: "Open project", description: "Opens a .prproj file and makes it the active project.", destructive: false },
    z.strictObject({
      path: projectPath,
      dialogs: z.boolean().default(false).describe("Let Premiere show its convert / locate-media / warning dialogs (they wait for the user)"),
      add_to_recent: z.boolean().default(true),
    }),
    (a) => ({ ...a, path: assertAllowed(a.path, ALLOWED_DIRS) }),
  );

  r.bridged(
    "save_project",
    {
      title: "Save project",
      description: "Saves the project, or saves a copy with path (Save As: the copy becomes the open project).",
      idempotent: true,
    },
    z.strictObject({ path: projectPath.optional() }),
    (a) => (a.path ? { path: assertAllowed(a.path, ALLOWED_DIRS) } : {}),
  );

  r.tool(
    "find_presets",
    {
      title: "Find presets",
      description:
        "Export presets (.epr, for export_sequence), sequence presets (.sqpreset, for create_sequence) and motion graphics templates (.mogrt, for insert_mogrt) installed with Premiere and Media Encoder.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Narrow it with query or kind.",
    },
    z.strictObject({
      query: z.string().optional().describe('Words that must all appear in the name, folder or format, e.g. "h264 1080"'),
      kind: z.enum(["export", "sequence", "mogrt"]).optional(),
      limit: z.number().int().min(1).max(200).default(40),
    }),
    async (a) => {
      const words = (a.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const all = findPresets(PRESET_DIRS).filter((p) => !a.kind || p.kind === a.kind);
      const norm = (s: string) => s.toLowerCase().replace(/[.\s_-]/g, "");
      const hits = all.filter((p) => {
        const hay = norm(`${p.path} ${p.format ?? ""}`);
        return words.every((w) => hay.includes(norm(w)));
      });
      return { presets: hits.slice(0, a.limit), ...(hits.length > a.limit ? { more: hits.length - a.limit } : {}) };
    },
  );
}
