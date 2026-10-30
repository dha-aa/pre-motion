// batch (several tool calls in one), run_script (the escape hatch) and uxp_docs (Adobe's reference).
import * as z from "zod/v4";
import { ALLOW_SCRIPT, DOCS } from "../config.ts";
import { Docs, sections, sectionText } from "../docs.ts";
import { ToolError, toErrorBody } from "../errors.ts";
import type { ToolRegistry } from "./registry.ts";

/** Pages longer than this come back as their section list: ask for one section. */
const PAGE_LIMIT = 12_000;

const docs = new Docs(DOCS);

/** Replaces "$N.path.to.value" strings with that part of step N's result (1-based). */
export function resolveRefs(v: unknown, results: unknown[]): unknown {
  if (typeof v === "string") {
    const m = /^\$(\d+)(?:\.(.+))?$/.exec(v);
    if (!m) return v;
    const n = Number(m[1]);
    if (n < 1 || n > results.length) throw new ToolError("BAD_ARGS", `${v} refers to step ${n}, but only ${results.length} step(s) ran before it.`);
    let cur: unknown = results[n - 1];
    for (const k of m[2] ? m[2].split(".") : []) {
      if (cur === null || typeof cur !== "object" || !(k in cur)) {
        throw new ToolError("BAD_ARGS", `${v}: step ${n}'s result has no "${k}".`, `Step ${n} returned ${JSON.stringify(results[n - 1]).slice(0, 300)}`);
      }
      cur = (cur as Record<string, unknown>)[k];
    }
    return cur;
  }
  if (Array.isArray(v)) return v.map((x) => resolveRefs(x, results));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRefs(x, results)]));
  return v;
}

export function registerMetaTools(r: ToolRegistry): void {
  r.tool(
    "batch",
    {
      title: "Batch",
      description:
        'Runs several tool calls in order in one request; stops at the first error (earlier steps stay done, each its own undo). An argument "$2.clips.0.id" is that part of step 2\'s result. Not for preview_frame, find_presets, uxp_docs or run_script.',
    },
    z.strictObject({
      steps: z
        .array(z.strictObject({ tool: z.string().min(1), args: z.record(z.string(), z.unknown()).default({}) }))
        .min(1)
        .max(50),
    }),
    async (a, signal) => {
      const results: unknown[] = [];
      for (const [i, s] of a.steps.entries()) {
        const step = r.steps.get(s.tool);
        try {
          if (!step || s.tool === "run_script") throw new ToolError("BAD_ARGS", `batch can't run ${s.tool}.`, "Steps are timeline and project tools: " + [...r.steps.keys()].filter((n) => n !== "run_script").join(", "));
          const parsed = step.schema.safeParse(resolveRefs(s.args, results));
          if (!parsed.success) {
            throw new ToolError("BAD_ARGS", parsed.error.issues.map((x) => `${x.path.join(".") || "(arguments)"}: ${x.message}`).join("; "));
          }
          results.push(await step.run(parsed.data, signal));
        } catch (e) {
          return { done: results.length, results, failed: { step: i + 1, tool: s.tool, error: toErrorBody(e) } };
        }
      }
      return { done: results.length, results };
    },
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
