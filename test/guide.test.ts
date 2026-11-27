// The guide can't teach what doesn't exist: its map names exactly the registered tools, and every example call in
// it passes that tool's real schema (batch examples through batch's own pre-check).
import { strict as assert } from "node:assert";
import { test } from "node:test";
import type * as z from "zod/v4";
import type { Bridge } from "../src/bridge.ts";
import { EXAMPLE, guideText, TOOL_MAP, TOPICS, topicText } from "../src/guide.ts";
import { createServer, SERVER_INSTRUCTIONS } from "../src/server.ts";
import { precheck, type BatchStep } from "../src/tools/meta.ts";

const stub: Bridge = { call: async () => ({}), warning: () => undefined, close: async () => {} };
const { tools, registry } = createServer(stub);

test("the guide's tool map names every registered tool once, and no other", () => {
  const mapped = TOOL_MAP.flatMap(([, rows]) => rows.map(([t]) => t));
  const twice = mapped.filter((t, i) => mapped.indexOf(t) !== i);
  assert.deepEqual(twice, [], "listed twice");
  assert.deepEqual([...mapped].sort(), [...tools].sort());
});

test("every example call in the guide passes its tool's schema", () => {
  let examples = 0;
  const bad: string[] = [];
  for (const topic of TOPICS) {
    for (const line of topicText(topic).split("\n")) {
      const m = EXAMPLE.exec(line);
      if (!m) {
        assert.ok(!/^ {2}[a-z_]+ \{/.test(line), `${topic}: looks like an example but doesn't parse: ${line}`);
        continue;
      }
      examples++;
      const [, tool, json] = m;
      const schema = registry.schemas.get(tool);
      if (!schema) {
        bad.push(`${topic}: no tool ${tool}`);
        continue;
      }
      let args: unknown;
      try {
        args = JSON.parse(json);
      } catch (e) {
        bad.push(`${topic}: ${tool}: bad JSON (${(e as Error).message})`);
        continue;
      }
      const parsed = (schema as z.ZodObject).safeParse(args);
      if (!parsed.success) {
        bad.push(`${topic}: ${tool}: ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
        continue;
      }
      if (tool === "batch") {
        const b = parsed.data as { steps: BatchStep[]; defaults?: Record<string, Record<string, unknown>> };
        try {
          precheck(b.steps, b.defaults, registry.schemas);
        } catch (e) {
          bad.push(`${topic}: batch: ${(e as Error).message}`);
        }
      }
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(examples >= 40, `${examples} examples`);
});

test("guide returns each topic asked for once, in order, and the map by default", () => {
  assert.ok(guideText(["tools"]).startsWith("# tools\nEvery pre-motion tool by job"));
  const two = guideText(["audio", "cutting"]);
  assert.ok(two.startsWith("# audio\n") && two.includes("\n\n# cutting\n"));
  // every topic is named in the map's header, so a model knows what to ask for
  const head = topicText("tools").split("\n")[0];
  for (const t of TOPICS.filter((t) => t !== "tools")) assert.ok(head.includes(`${t} (`), t);
});

test("the instructions send the model to guide first and fit Claude Code's 4,096 characters", () => {
  assert.match(SERVER_INSTRUCTIONS, /^Controls a live Adobe Premiere Pro.*\nFirst call guide/);
  assert.match(SERVER_INSTRUCTIONS, /review_edit/);
  assert.ok(SERVER_INSTRUCTIONS.length <= 4096, `${SERVER_INSTRUCTIONS.length} characters`);
});
