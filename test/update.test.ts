// The update check (ported from ae-motion): newest vX.Y.Z tag on GitHub, once a day, cached, never failing a call.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "pm-update-"));
let tags: unknown = [{ name: "v0.8.0" }, { name: "v0.10.1" }, { name: "v0.9.9" }, { name: "nightly" }];
let status = 200;
let asked = 0;
const http = createServer((_req, res) => {
  asked++;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(tags));
});
await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
process.env.PRE_MOTION_UPDATE_URL = `http://127.0.0.1:${(http.address() as { port: number }).port}/tags`;
process.env.PRE_MOTION_UPDATE_CACHE = join(dir, "update.json");
process.env.PRE_MOTION_UPDATE_CHECK = "1";
const { checkForUpdates, isNewer, knownUpdate, latestTag } = await import("../src/update.ts");
const { VERSION } = await import("../src/config.ts");

test("versions: numeric order (0.10.1 after 0.9.9), only vX.Y.Z tags", () => {
  assert.ok(isNewer("0.10.1", "0.9.9"));
  assert.ok(!isNewer("0.8.0", "0.8.0"));
  assert.ok(!isNewer("nightly", "0.1.0"));
  assert.equal(latestTag(["v0.8.0", "v0.10.1", "v0.9.9", "nightly", "v1.0"]), "v0.10.1");
  assert.equal(latestTag(["main"]), undefined);
});

test("check: the newest tag, how to update, cached for a day; force asks again; a failure is an answer, not an error", async () => {
  const r = await checkForUpdates();
  assert.equal(r?.latest, "0.10.1");
  assert.equal(r?.current, VERSION);
  assert.equal(r?.update_available, isNewer("0.10.1", VERSION));
  if (r?.update_available) assert.match(r.how ?? "", /npm run update/);
  assert.equal(JSON.parse(readFileSync(join(dir, "update.json"), "utf8")).latest, "0.10.1");
  const n = asked;
  await checkForUpdates();
  assert.equal(asked, n, "the day's answer, from the cache");
  assert.deepEqual(knownUpdate()?.latest, "0.10.1");
  // GitHub down: the cached answer stays, with the error
  status = 503;
  const down = await checkForUpdates(true);
  assert.equal(asked, n + 1);
  assert.deepEqual([down?.latest, /503/.test(down?.error ?? "")], ["0.10.1", true]);
  // no release tags yet
  status = 200;
  tags = [{ name: "main" }];
  writeFileSync(join(dir, "update.json"), "{}");
  const none = await checkForUpdates(true);
  assert.deepEqual([none?.latest, none?.update_available, /No release tags/.test(none?.error ?? "")], [null, false, true]);
  http.close();
});
