// Writes docs/tools.md, the tool reference, from the server's own registered tools (titles, descriptions, read-only)
// grouped as the guide's tool map: it can't drift from the code (test/docs.test.ts fails when it is out of date).
//
//   npm run docs            write it
//   node scripts/tools-doc.ts --check   exit 1 when docs/tools.md differs
import { readFileSync, writeFileSync } from "node:fs";
import type { Bridge } from "../src/bridge.ts";
import { TOOL_MAP } from "../src/guide.ts";
import { createServer } from "../src/server.ts";

const FILE = new URL("../docs/tools.md", import.meta.url);

export function toolsDoc(): string {
  const stub: Bridge = { call: async () => ({}), warning: () => undefined, close: async () => {} };
  const { registry } = createServer(stub);
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
  const count = registry.metas.size;
  const out = [
    "# Tool reference",
    "",
    `${count} tools. Generated from the server (\`npm run docs\`): each tool's description is what the model reads in \`tools/list\`, which also carries the full argument schema. The \`guide\` tool serves how-tos with example calls checked against these schemas.`,
    "",
    "## Conventions",
    "",
    "- Ids: sequences and project items have string ids (`get_project`). Clips are positions: `V1.2` is track V1, the 2nd clip from the left. Tracks are `V1`, `A2` (V1 is the bottom video track).",
    "- Edits return only what they changed: the clips placed or changed (id, name, timing), `moved` for ids that shifted (`\"V1.3-V1.8 -> V1.4-V1.9\"`) and each track's `count`. `get_sequence` reads the rest. Results leave out default values.",
    "- Units: seconds on the sequence timeline (snapped to frames); source in / out in seconds from the media start; colours `[r,g,b]` 0-1; Motion Position `[x,y]` normalised to the frame; Scale %; Opacity 0-100; Volume dB.",
    "- Every change is one undo step in Premiere. A call that changes the project first waits until Premiere accepts changes (nothing is done meanwhile); `BUSY` means it kept refusing and nothing changed.",
    "- Errors are `{error: {code, message, hint}}`: follow the hint. A result that waited over 2 s on Premiere says so (`waited`).",
    "- `batch` runs several calls in one request, with `$name.path` references to earlier results.",
    "- Which tools a client sees: Claude Code all of them (it loads definitions only when used); other clients the core, the rest named in the instructions and listed by `load_tools` (`PRE_MOTION_TOOLS`).",
    "",
    "## Tools",
    "",
  ];
  const done = new Set<string>();
  for (const [area, rows] of TOOL_MAP) {
    out.push(`### ${area}`, "", "| Tool | Changes the project | What it does |", "|---|---|---|");
    for (const [name] of rows) {
      const m = registry.metas.get(name);
      if (!m) continue;
      done.add(name);
      out.push(`| \`${name}\` | ${m.readOnly ? "no" : "yes"} | **${cell(m.title)}.** ${cell(m.description)} |`);
    }
    out.push("");
  }
  const rest = [...registry.metas.keys()].filter((n) => !done.has(n));
  if (rest.length) throw new Error(`Not in the guide's tool map: ${rest.join(", ")}`);
  return out.join("\n");
}

if (import.meta.url === new URL(process.argv[1], "file://").href || process.argv[1]?.endsWith("tools-doc.ts")) {
  const text = toolsDoc();
  if (process.argv.includes("--check")) {
    let now = "";
    try {
      now = readFileSync(FILE, "utf8");
    } catch {
      // missing
    }
    if (now !== text) {
      console.error("docs/tools.md is out of date: npm run docs");
      process.exit(1);
    }
  } else {
    writeFileSync(FILE, text);
    console.log(`docs/tools.md: ${text.split("\n").length} lines`);
  }
}
