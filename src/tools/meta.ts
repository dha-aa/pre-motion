// guide (which tool does what), batch (several tool calls in one), run_script (the escape hatch) and uxp_docs
// (Adobe's reference).
import * as z from "zod/v4";
import { ALLOW_SCRIPT, DOCS, VERSION } from "../config.ts";
import { checkForUpdates } from "../update.ts";
import { Docs, sections, sectionText } from "../docs.ts";
import { guideState, guideText, TOPICS, type Topic } from "../guide.ts";
import { ToolError, toErrorBody } from "../errors.ts";
import { PlainText, type ToolRegistry } from "./registry.ts";

/** Pages longer than this come back as their section list: ask for one section. */
const PAGE_LIMIT = 12_000;

const docs = new Docs(DOCS);

const MAX_STEPS = 50;
/** "$2.items.0.id" or "$imp.items.0.id": a step number or a declared name, then a dotted path. */
const REF = /^\$(\d+|[A-Za-z_]\w*)((?:\.[\w-]+)*)$/;
const NAME = /^[A-Za-z_]\w*$/;
/** Not steps: run_script stays a deliberate call; open / new / close project would leave later steps elsewhere. */
const NOT_IN_BATCH = new Set(["run_script", "open_project", "new_project", "close_project", "preview_frame", "batch", "guide", "load_tools"]);
const LITERAL = 'Text that starts with "$" is written "$$" ("$$99").';

/** Step names declared with as, to their 1-based step number. */
export type Names = Map<string, number>;

export interface BatchStep {
  tool: string;
  args: Record<string, unknown>;
  as?: string;
}

/** The step a string refers to, or null when it is plain text ("$TSLA" with no step named TSLA stays text). */
function refStep(v: string, names?: Names): { n: number; path: string[] } | null {
  const m = REF.exec(v);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : names?.get(m[1]);
  return n === undefined ? null : { n, path: m[2] ? m[2].slice(1).split(".") : [] };
}

/**
 * Replaces "$N.path" / "$name.path" strings with that part of an earlier step's result (1-based); "$$..." is the
 * literal "$...".
 */
export function resolveRefs(v: unknown, results: unknown[], names?: Names): unknown {
  if (typeof v === "string") {
    if (v.startsWith("$$")) return v.slice(1);
    const ref = refStep(v, names);
    if (!ref) return v;
    const { n, path } = ref;
    if (n < 1 || n > results.length) throw new ToolError("BAD_ARGS", `${v} refers to step ${n}, but only ${results.length} step(s) ran before it.`, `Refer only to earlier steps ($1 is the first). ${LITERAL}`);
    let cur: unknown = results[n - 1];
    for (const k of path) {
      if (cur === null || typeof cur !== "object" || !(k in cur)) {
        throw new ToolError("BAD_ARGS", `${v}: step ${n}'s result has no "${k}".`, `Step ${n} returned ${JSON.stringify(results[n - 1]).slice(0, 300)}`);
      }
      cur = (cur as Record<string, unknown>)[k];
    }
    return cur;
  }
  if (Array.isArray(v)) return v.map((x) => resolveRefs(x, results, names));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRefs(x, results, names)]));
  return v;
}

type Path = Array<string | number>;

/** Where reference strings sit in v, as key paths, with the step each points to. */
function refPaths(v: unknown, names: Names, at: Path = [], out: Array<{ path: Path; n: number; text: string }> = []) {
  if (typeof v === "string" && !v.startsWith("$$")) {
    const r = refStep(v, names);
    if (r) out.push({ path: at, n: r.n, text: v });
  } else if (Array.isArray(v)) v.forEach((x, i) => refPaths(x, names, [...at, i], out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) refPaths(x, names, [...at, k], out);
  return out;
}

const isPlain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** base with over on top: nested plain objects merged key by key, everything else (arrays too) replaced. */
export function mergeArgs(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, x] of Object.entries(over)) out[k] = isPlain(x) && isPlain(out[k]) ? mergeArgs(out[k] as Record<string, unknown>, x) : x;
  return out;
}

/** Every string in v that doesn't start with "$$". */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") {
    if (!v.startsWith("$$")) out.push(v);
  } else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

// zod reports array indexes as numbers; a path may come from either side
const under = (p: PropertyKey[], prefix: Path) => prefix.length <= p.length && prefix.every((k, i) => String(p[i]) === String(k));

/**
 * Everything that can be known before any step runs: tool names, step names, references (to earlier steps
 * only) and each step's arguments against its schema, except where a reference will fill them in. Returns the
 * steps with defaults merged and the declared names; throws BAD_ARGS listing every problem.
 */
export function precheck(steps: BatchStep[], defaults: Record<string, Record<string, unknown>> | undefined, schemas: Map<string, z.ZodObject>): { steps: BatchStep[]; names: Names } {
  const names: Names = new Map();
  const problems: string[] = [];
  const merged = steps.map((s, i) => {
    const tool = s.tool.replace(/^mcp__.+?__/, "");
    if (s.as !== undefined) {
      if (!NAME.test(s.as)) problems.push(`step ${i + 1}: as "${s.as}": letters, digits and _, starting with a letter or _`);
      else if (names.has(s.as)) problems.push(`step ${i + 1}: as "${s.as}" is already step ${names.get(s.as)}'s name`);
      else names.set(s.as, i + 1);
    }
    return { ...s, tool, args: defaults?.[tool] ? mergeArgs(defaults[tool], s.args) : s.args };
  });
  for (const t of Object.keys(defaults ?? {})) if (!merged.some((s) => s.tool === t)) problems.push(`defaults names ${t}, which no step runs`);
  merged.forEach((s, i) => {
    const schema = schemas.get(s.tool);
    if (!schema || NOT_IN_BATCH.has(s.tool)) {
      problems.push(`step ${i + 1}: batch can't run ${s.tool}`);
      return;
    }
    const refs = refPaths(s.args, names);
    for (const r of refs) if (r.n < 1 || r.n > i) problems.push(`step ${i + 1}: ${r.text} refers to step ${r.n}, which has not run before it`);
    // "$TSLA" stays text, but "$img.items.0.id" with no step named img is a misspelt reference.
    for (const t of strings(s.args)) {
      const m = REF.exec(t);
      if (m && m[2] && !/^\d+$/.test(m[1]) && !names.has(m[1])) {
        problems.push(`step ${i + 1}: ${t}: no step is named ${m[1]}${names.size ? ` (named: ${[...names.keys()].join(", ")})` : ""}`);
      }
    }
    // Reference strings stay in place: the issues they cause are left for the run, when they are filled in.
    const parsed = schema.safeParse(s.args);
    if (!parsed.success) {
      for (const x of parsed.error.issues) {
        if (refs.some((r) => under(x.path, r.path))) continue;
        problems.push(`step ${i + 1} (${s.tool}): ${x.path.join(".") || "(arguments)"}: ${x.message}`);
      }
    }
  });
  if (problems.length) {
    throw new ToolError("BAD_ARGS", `Nothing ran: ${problems.join("; ")}.`, `Steps can be: ${[...schemas.keys()].filter((n) => !NOT_IN_BATCH.has(n)).join(", ")}. ${LITERAL}`);
  }
  return { steps: merged, names };
}

/**
 * Edits return the tracks they changed, with the clip ids as they are then; a later step that lists the same track
 * makes that listing out of date (ids move after edits). Each track is kept only in the last result that lists it:
 * in real use the stale listings were 37% of what batch returned. References ran against the full results before.
 */
export function dropSuperseded(results: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out = [...results];
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i] as { tracks?: unknown } | null;
    if (!r || typeof r !== "object" || !Array.isArray(r.tracks)) continue;
    const tracks = r.tracks as Array<{ id?: unknown }>;
    const keep = tracks.filter((t) => typeof t?.id !== "string" || !seen.has(t.id));
    for (const t of tracks) if (typeof t?.id === "string") seen.add(t.id);
    if (keep.length === tracks.length) continue;
    const later = tracks.filter((t) => !keep.includes(t)).map((t) => t.id as string);
    const { tracks: _, ...rest } = r as Record<string, unknown>;
    out[i] = { ...rest, ...(keep.length ? { tracks: keep } : {}), tracks_later: later };
  }
  return out;
}

export function registerMetaTools(r: ToolRegistry): void {
  r.tool(
    "guide",
    {
      title: "Guide",
      description:
        "Which tool does each job, and how-tos per area with example calls checked against the real schemas. No Premiere needed: call it before editing, and an area's topic before using its tools. Default topic: tools (the map, listing the topics).",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({ topics: z.array(z.enum(TOPICS)).min(1).max(TOPICS.length).optional() }),
    async (a) => {
      guideState.read = true;
      return new PlainText(guideText([...new Set<Topic>(a.topics ?? ["tools"])]));
    },
  );

  r.tool(
    "batch",
    {
      title: "Batch",
      description:
        'Runs several tool calls in order in one request. Every step is checked before any runs; it stops at the first error (earlier steps stay done, each its own undo). Name a step with as and pass "$name.items.0.id" (or "$2.items.0.id") for part of its result; "$$" is a literal "$". defaults: {tool: args} merged under every step of that tool. A track a later step lists again is shown only there (earlier results name it in tracks_later). Not for preview_frame, run_script or opening / closing projects.',
    },
    z.strictObject({
      steps: z
        .array(
          z.strictObject({
            tool: z.string().min(1),
            args: z.record(z.string(), z.unknown()).default({}),
            as: z.string().min(1).max(40).optional().describe('Name for "$name.path" references'),
          }),
        )
        .min(1)
        .max(MAX_STEPS),
      defaults: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe("Arguments shared by every step of a tool"),
    }),
    async (a, signal) => {
      const { steps, names } = precheck(a.steps, a.defaults, r.schemas);
      const results: unknown[] = [];
      for (const [i, s] of steps.entries()) {
        try {
          const parsed = r.schemas.get(s.tool)!.safeParse(resolveRefs(s.args, results, names));
          if (!parsed.success) throw new ToolError("BAD_ARGS", parsed.error.issues.map((x) => `${x.path.join(".") || "(arguments)"}: ${x.message}`).join("; "));
          results.push(await r.runs.get(s.tool)!(parsed.data, signal));
        } catch (e) {
          return { done: results.length, results: dropSuperseded(results), failed: { step: i + 1, tool: s.tool, error: toErrorBody(e) } };
        }
      }
      return { done: results.length, results: dropSuperseded(results) };
    },
  );

  r.tool(
    "check_for_updates",
    {
      title: "Check for updates",
      description:
        "Whether a newer pre-motion release exists (GitHub version tags): current and latest versions, update_available and, when there is one, how to update. Uses the day's cached answer unless force. Off when PRE_MOTION_UPDATE_CHECK=0.",
      readOnly: true,
      openWorld: true,
    },
    z.strictObject({ force: z.boolean().default(false).describe("Ask GitHub now, not the day's cached answer") }),
    async (a) => (await checkForUpdates(a.force)) ?? { current: VERSION, disabled: true, note: "Update checks are off (PRE_MOTION_UPDATE_CHECK=0)." },
  );

  r.tool(
    "run_script",
    {
      title: "Run UXP script",
      description:
        "Last resort, when no tool covers it: runs JavaScript inside the plugin as an async function body with ppro (require('premierepro')), uxp and project (the active project) in scope; returns its JSON-serialisable return value. Changes go through project.lockedAccess + executeTransaction (uxp_docs). Off unless PRE_MOTION_ALLOW_SCRIPT=1.",
    },
    z.strictObject({ code: z.string().min(1).max(50_000) }),
    async (a, signal) => {
      if (!ALLOW_SCRIPT) throw new ToolError("FORBIDDEN", "run_script is disabled.", "The user can enable it by setting PRE_MOTION_ALLOW_SCRIPT=1 in the server's environment.");
      return r.call("run_script", a, signal);
    },
  );

  r.tool(
    "uxp_docs",
    {
      title: "UXP docs",
      description:
        "Adobe's Premiere UXP reference (classes, methods, constants, events; Apache-2.0): search it with query, then read a page, or one section of it (a method name). Check a signature here before writing run_script code.",
      readOnly: true,
      idempotent: true,
      openWorld: true,
    },
    z.strictObject({
      query: z.string().min(1).optional().describe('e.g. "createRemoveItemsAction" or "keyframe interpolation"'),
      page: z.string().min(1).optional().describe('Page id from a search, e.g. "ppro-reference/classes/sequence"'),
      section: z.string().min(1).optional().describe("Heading within the page, e.g. a method name"),
      limit: z.number().int().min(1).max(30).default(8),
    }),
    async (a) => {
      if (!a.query && !a.page) throw new ToolError("BAD_ARGS", "Pass query to search, or page to read.");
      if (!a.page) return { hits: await docs.search(a.query!, a.limit), source: "github.com/AdobeDocs/uxp-premiere-pro (Apache-2.0)" };
      const text = await docs.page(a.page);
      const secs = sections(text);
      if (a.section) {
        const want = a.section.toLowerCase();
        let i = secs.findIndex((x) => x.title.toLowerCase() === want);
        if (i < 0) i = secs.findIndex((x) => x.title.toLowerCase().includes(want));
        if (i < 0) throw new ToolError("NOT_FOUND", `No section "${a.section}" in ${a.page}.`, "Sections: " + secs.map((x) => x.title).filter(Boolean).join(", "));
        return { page: a.page, section: secs[i].title, text: sectionText(secs, i) };
      }
      if (text.length > PAGE_LIMIT) {
        const top = Math.min(...secs.filter((x) => x.level >= 2).map((x) => x.level));
        return { page: a.page, note: `Long page (${text.length} characters): read one section.`, sections: secs.filter((x) => x.level > 0 && x.level <= Math.max(top, 3)).map((x) => x.title) };
      }
      return { page: a.page, text };
    },
  );
}
