// How pre-motion does in real use: every pre-motion call in this computer's Claude Code transcripts
// (~/.claude/projects/*/*.jsonl), with its result: error rate, how long calls took, how big results were, the worst
// tools and error codes. Compare with ae-motion (`--server ae-motion`), or only calls after a release (`--since`).
// Reads local files only; prints numbers, no transcript text.
//
//   npm run usage-report [-- --since 2026-12-18] [--server ae-motion] [--projects ~/.claude/projects]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Call {
  tool: string;
  at: number;
  ms?: number;
  chars: number;
  error?: string;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

/** The calls to one MCP server's tools in some transcript lines, paired with their results. */
export function callsIn(lines: string[], server: string): Call[] {
  const open = new Map<string, { tool: string; at: number }>();
  const out: Call[] = [];
  for (const line of lines) {
    let o: { timestamp?: string; message?: { content?: unknown } };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Date.parse(o.timestamp ?? "");
    const content = o.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content as Array<Record<string, unknown>>) {
      if (b.type === "tool_use" && typeof b.name === "string" && b.name.includes(`${server}__`)) {
        open.set(b.id as string, { tool: b.name.split("__").pop()!, at });
      } else if (b.type === "tool_result" && open.has(b.tool_use_id as string)) {
        const call = open.get(b.tool_use_id as string)!;
        const c = b.content;
        const text = Array.isArray(c) ? (c as Array<{ type?: string; text?: string }>).filter((x) => x.type === "text").map((x) => x.text ?? "").join("") : String(c ?? "");
        // the user declining a call, or Claude Code's own permission check: not the server's doing
        if (/doesn't want to proceed|auto mode cannot determine|classifier/.test(text.slice(0, 300))) continue;
        // an error result, or a batch that stopped at a failed step
        const failed = /"failed":\{"step":\d+,"tool":"\w+","error":\{"code":"(\w+)"/.exec(text);
        const code = failed?.[1] ?? /"code"\s*:\s*"(\w+)"/.exec(text.slice(0, 400))?.[1];
        const error = b.is_error === true || /^\{"error"/.test(text) || failed ? (code ?? "ERROR") : undefined;
        out.push({ tool: call.tool, at: call.at, ...(Number.isFinite(at) && Number.isFinite(call.at) ? { ms: at - call.at } : {}), chars: text.length, ...(error ? { error } : {}) });
      }
    }
  }
  return out;
}

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : 0);

export function report(calls: Call[]): string {
  if (!calls.length) return "No calls found.";
  const errors = calls.filter((c) => c.error);
  const ms = calls.flatMap((c) => (c.ms === undefined ? [] : [c.ms]));
  const lines = [
    `${calls.length} calls, ${errors.length} errors (${((100 * errors.length) / calls.length).toFixed(1)}%)`,
    `time: median ${(pct(ms, 0.5) / 1000).toFixed(1)} s, slowest 10% over ${(pct(ms, 0.9) / 1000).toFixed(1)} s`,
    `result: ${Math.round(calls.reduce((s, c) => s + c.chars, 0) / calls.length)} characters on average`,
    "",
    "by tool (calls, error %, median s, average characters):",
  ];
  const by = new Map<string, Call[]>();
  for (const c of calls) by.set(c.tool, [...(by.get(c.tool) ?? []), c]);
  for (const [tool, cs] of [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 20)) {
    const e = cs.filter((c) => c.error).length;
    const t = cs.flatMap((c) => (c.ms === undefined ? [] : [c.ms]));
    lines.push(`  ${tool.padEnd(20)} ${String(cs.length).padStart(5)} ${((100 * e) / cs.length).toFixed(0).padStart(4)}% ${(pct(t, 0.5) / 1000).toFixed(1).padStart(6)} ${String(Math.round(cs.reduce((s, c) => s + c.chars, 0) / cs.length)).padStart(7)}`);
  }
  const codes = new Map<string, number>();
  for (const c of errors) codes.set(c.error!, (codes.get(c.error!) ?? 0) + 1);
  if (codes.size) lines.push("", "errors: " + [...codes].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", "));
  return lines.join("\n");
}

if (process.argv[1]?.endsWith("usage-report.ts")) {
  const root = arg("--projects") ?? join(homedir(), ".claude", "projects");
  const server = arg("--server") ?? "pre-motion";
  const since = arg("--since") ? Date.parse(arg("--since")!) : 0;
  const calls: Call[] = [];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root);
  } catch {
    console.log(`No transcripts at ${root}.`);
    process.exit(0);
  }
  for (const d of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(join(root, d)).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const p = join(root, d, f);
      if (since && statSync(p).mtimeMs < since) continue;
      const text = readFileSync(p, "utf8");
      if (!text.includes(`${server}__`)) continue;
      calls.push(...callsIn(text.split("\n"), server).filter((c) => !since || c.at >= since));
    }
  }
  console.log(`${server}${since ? ` since ${new Date(since).toISOString().slice(0, 16)}` : ""}: ${report(calls)}`);
}
