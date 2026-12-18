// batch's pre-check and references (src/tools/meta.ts), with the server's real schemas.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Bridge } from "../src/bridge.ts";
import { createServer } from "../src/server.ts";
import { dropSuperseded, mergeArgs, precheck, resolveRefs } from "../src/tools/meta.ts";

const stub: Bridge = { call: async () => ({}), warning: () => undefined, close: async () => {} };
const { schemas } = createServer(stub).registry;

const fails = (f: () => unknown, re: RegExp) =>
  assert.throws(f, (e: { code: string; message: string }) => {
    assert.equal(e.code, "BAD_ARGS");
    assert.match(e.message, re);
    assert.match(e.message, /^Nothing ran/);
    return true;
  });

test("named steps: $name.path resolves like $N.path; plain $words stay text; $$ is a literal $", () => {
  const names = new Map([["imp", 1]]);
  const results = [{ items: [{ id: "101" }, { id: "102" }] }];
  assert.deepEqual(resolveRefs({ a: "$imp.items.1.id", b: "$1.items.0.id", c: "$TSLA", d: "$$99", e: "$$imp.items" }, results, names), {
    a: "102",
    b: "101",
    c: "$TSLA",
    d: "$99",
    e: "$imp.items",
  });
});

test("precheck: references only to earlier steps, names declared once and spelt right", () => {
  const ok = precheck(
    [
      { tool: "import_media", as: "imp", args: { paths: ["/a.mp4"] } },
      { tool: "create_sequence", args: { name: "Cut", item_ids: ["$imp.items.0.id"] } },
    ],
    undefined,
    schemas,
  );
  assert.equal(ok.names.get("imp"), 1);
  fails(() => precheck([{ tool: "create_sequence", args: { name: "Cut", item_ids: ["$2.items.0.id"] } }, { tool: "import_media", args: { paths: ["/a.mp4"] } }], undefined, schemas), /refers to step 2, which has not run/);
  fails(() => precheck([{ tool: "import_media", as: "imp", args: { paths: ["/a"] } }, { tool: "create_sequence", args: { name: "x", item_ids: ["$img.items.0.id"] } }], undefined, schemas), /no step is named img \(named: imp\)/);
  fails(() => precheck([{ tool: "import_media", as: "a", args: { paths: ["/a"] } }, { tool: "import_media", as: "a", args: { paths: ["/b"] } }], undefined, schemas), /already step 1's name/);
  fails(() => precheck([{ tool: "import_media", as: "1x", args: { paths: ["/a"] } }], undefined, schemas), /as "1x"/);
});

test("precheck: every step's arguments are checked before any runs, except where a reference fills them in", () => {
  // the second step's error stops the first from running
  fails(() => precheck([{ tool: "import_media", args: { paths: ["/a"] } }, { tool: "delete_clips", args: { clips: ["V1.1"], bogus: 1 } }], undefined, schemas), /step 2 \(delete_clips\).*Unrecognized key/);
  // a reference where a clip id is expected is fine until it runs
  precheck([{ tool: "get_sequence", args: {} }, { tool: "delete_clips", args: { clips: ["$1.tracks.0.clips.0.id"] } }], undefined, schemas);
  // a whole array from a reference too
  precheck([{ tool: "get_sequence", args: {} }, { tool: "delete_clips", args: { clips: "$1.ids" } }], undefined, schemas);
  fails(() => precheck([{ tool: "run_script", args: { code: "1" } }], undefined, schemas), /can't run run_script/);
  fails(() => precheck([{ tool: "preview_frame", args: {} }], undefined, schemas), /can't run preview_frame/);
  fails(() => precheck([{ tool: "nope", args: {} }], undefined, schemas), /can't run nope/);
  // client-prefixed names are the same tool
  assert.equal(precheck([{ tool: "mcp__pre-motion__get_sequence", args: {} }], undefined, schemas).steps[0].tool, "get_sequence");
});

test("defaults: merged under each step of their tool (objects key by key, arrays replaced); unused defaults are an error", () => {
  assert.deepEqual(mergeArgs({ a: 1, o: { x: 1, y: 2 }, l: [1, 2] }, { o: { y: 3 }, l: [9] }), { a: 1, o: { x: 1, y: 3 }, l: [9] });
  const { steps } = precheck(
    [
      { tool: "transition", args: { clips: ["V1.1"] } },
      { tool: "transition", args: { clips: ["V1.2"], duration: 1 } },
    ],
    { transition: { duration: 0.4, at: "start" } },
    schemas,
  );
  assert.deepEqual(steps.map((s) => s.args), [
    { duration: 0.4, at: "start", clips: ["V1.1"] },
    { duration: 1, at: "start", clips: ["V1.2"] },
  ]);
  fails(() => precheck([{ tool: "transition", args: { clips: ["V1.1"] } }], { set_clip: { shift: 1 } }, schemas), /defaults names set_clip, which no step runs/);
});

test("results: a track a later step lists again is kept only there (its earlier clip ids are out of date)", () => {
  const v1 = (n: number) => ({ id: "V1", clips: Array.from({ length: n }, (_, i) => ({ id: `V1.${i + 1}` })) });
  const a1 = { id: "A1", clips: [] };
  const out = dropSuperseded([{ placed: ["V1.1"], tracks: [v1(1), a1] }, { clip: "V1.1", param: { value: 1 } }, { tracks: [v1(2)] }, "text"]);
  assert.deepEqual(out, [{ placed: ["V1.1"], tracks: [a1], tracks_later: ["V1"] }, { clip: "V1.1", param: { value: 1 } }, { tracks: [v1(2)] }, "text"]);
  // every track superseded: no empty list
  assert.deepEqual(dropSuperseded([{ tracks: [v1(1)] }, { tracks: [v1(2)] }])[0], { tracks_later: ["V1"] });
});
