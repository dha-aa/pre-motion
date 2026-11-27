// After-export checks and delivery (src/check.ts) on files made by ffmpeg with known faults. Skipped without ffmpeg.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkMedia, deliver, findFfmpeg } from "../src/check.ts";

const ff = findFfmpeg();
const dir = mkdtempSync(join(tmpdir(), "prm-check-"));
const make = (name: string, args: string[]) => {
  const out = join(dir, name);
  execFileSync(ff!, ["-v", "error", "-y", ...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out]);
  return out;
};
// 8 s: moving picture 0-2, black 2-3.5, moving 3.5-5, frozen 5-8; a tone with silence 4-6
function faulty(): string {
  return make("faulty.mp4", [
    "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=8",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=8",
    "-filter_complex",
    "[0:v]drawbox=enable='between(t,2,3.5)':c=black:t=fill,split[m][s];[m][s]freezeframes=first=125:last=200:replace=124[v];[1:a]volume=enable='between(t,4,6)':volume=0[a]",
    "-map", "[v]", "-map", "[a]",
  ]);
}

test("checkMedia: black, frozen and silent stretches, a quiet mix, and a length that doesn't match", { skip: !ff && "needs ffmpeg" }, async () => {
  const c = await checkMedia(ff!, faulty(), 10);
  assert.equal(c.duration, 8);
  assert.ok(c.video && c.audio);
  assert.equal(c.black.length, 1);
  assert.ok(Math.abs(c.black[0][0] - 2) <= 0.1 && Math.abs(c.black[0][1] - 3.5) <= 0.1, JSON.stringify(c.black));
  assert.equal(c.frozen.length, 1);
  assert.ok(Math.abs(c.frozen[0][0] - 5) <= 0.2 && c.frozen[0][1] >= 7.9, JSON.stringify(c.frozen));
  assert.equal(c.silent.length, 1);
  assert.ok(Math.abs(c.silent[0][0] - 4) <= 0.1 && Math.abs(c.silent[0][1] - 6) <= 0.1, JSON.stringify(c.silent));
  assert.ok(c.loudness_lufs !== undefined && c.loudness_timeline?.length === 8);
  assert.match(c.issues[0], /runs 8 s, the sequence 10 s: cut short/);
  for (const k of ["Black picture 2-3.5 s", "Silence 4-6 s", "Frozen picture 5-8 s"]) assert.ok(c.issues.some((i) => i.startsWith(k)), `${k} in ${c.issues}`);
});

test("checkMedia: a clean file has no issues; a file that isn't media says so", { skip: !ff && "needs ffmpeg" }, async () => {
  const clean = make("clean.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4:sample_rate=48000"]);
  const c = await checkMedia(ff!, clean, 4);
  assert.deepEqual(c.issues, [], c.issues.join(" | "));
  const junk = join(dir, "junk.mp4");
  execFileSync("sh", ["-c", `head -c 1024 /dev/urandom > "${junk}"`]);
  assert.match((await checkMedia(ff!, junk)).issues[0], /no video or audio stream/);
});

test("deliver: an H.264 MP4 at the loudness target", { skip: !ff && "needs ffmpeg" }, async () => {
  const quiet = make("quiet.mp4", ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-af", "volume=-30dB"]);
  const before = await checkMedia(ff!, quiet);
  assert.ok(before.loudness_lufs! < -24 && before.issues.some((i) => i.startsWith("Quiet mix")));
  const out = join(dir, "quiet-social.mp4");
  assert.deepEqual(await deliver(ff!, quiet, out, -14), { ok: true });
  const after = await checkMedia(ff!, out, 6);
  assert.ok(Math.abs(after.loudness_lufs! + 14) <= 1, `delivered at ${after.loudness_lufs} LUFS`);
  assert.ok(after.true_peak_db! <= -0.5, `true peak ${after.true_peak_db}`);
  assert.deepEqual(after.issues, []);
});
