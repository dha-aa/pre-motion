// The usage report: calls paired with their results, errors counted the same way for pre-motion and ae-motion.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { callsIn, report } from "../scripts/usage-report.ts";

const use = (id: string, name: string, t: string) => JSON.stringify({ timestamp: t, message: { content: [{ type: "tool_use", id, name: `mcp__${name}`, input: {} }] } });
const result = (id: string, text: string, t: string, isError = false) =>
  JSON.stringify({ timestamp: t, message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: [{ type: "text", text }] }] } });

test("usage report: errors (error results, failed batch steps), times, sizes; the user's own refusals don't count", () => {
  const lines = [
    use("1", "pre-motion__get_sequence", "2026-12-18T10:00:00Z"),
    result("1", '{"id":"s","tracks":[]}', "2026-12-18T10:00:01.500Z"),
    use("2", "pre-motion__set_param", "2026-12-18T10:00:02Z"),
    result("2", '{"error":{"code":"PR_ERROR","message":"no longer valid"}}', "2026-12-18T10:00:12Z"),
    use("3", "pre-motion__batch", "2026-12-18T10:00:13Z"),
    result("3", '{"done":1,"results":[{}],"failed":{"step":2,"tool":"set_clip","error":{"code":"TIMEOUT","message":"x"}}}', "2026-12-18T10:00:14Z"),
    use("4", "pre-motion__place_clip", "2026-12-18T10:00:15Z"),
    result("4", "The user doesn't want to proceed with this tool use.", "2026-12-18T10:00:16Z", true),
    use("5", "ae-motion__get_comp", "2026-12-18T10:00:17Z"),
    result("5", "{}", "2026-12-18T10:00:18Z"),
    "not json",
  ];
  const calls = callsIn(lines, "pre-motion");
  assert.deepEqual(calls.map((c) => [c.tool, c.error, c.ms]), [["get_sequence", undefined, 1500], ["set_param", "PR_ERROR", 10000], ["batch", "TIMEOUT", 1000]]);
  const text = report(calls);
  assert.match(text, /^3 calls, 2 errors \(66\.7%\)/);
  assert.match(text, /errors: PR_ERROR 1, TIMEOUT 1|errors: TIMEOUT 1, PR_ERROR 1/);
  assert.equal(callsIn(lines, "ae-motion").length, 1);
});
