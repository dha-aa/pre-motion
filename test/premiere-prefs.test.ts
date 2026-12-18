// Premiere's preferences file: Media Intelligence (background analysis of imported media) read and set, the newest
// Premiere version first, a backup kept. The API can't reach this setting (only three preference keys).
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MEDIA_INTELLIGENCE, mediaIntelligenceOn, prefsFiles, readPref, setPref } from "../src/premiere-prefs.ts";

const PREFS = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3">
	<Preferences ObjectID="1" Version="30">
		<Properties Version="1">
			<BE.Prefs.Audio.AutoPeakGeneration>true</BE.Prefs.Audio.AutoPeakGeneration>
${body}		</Properties>
	</Preferences>
</PremiereData>
`;

function home(versions: Record<string, string>): string {
  const h = mkdtempSync(join(tmpdir(), "pm-prefs-"));
  for (const [v, body] of Object.entries(versions)) {
    const d = join(h, "Documents", "Adobe", "Premiere Pro", v, "Profile-me");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "Adobe Premiere Pro Prefs"), PREFS(body));
  }
  return h;
}

test("prefsFiles: every profile, the newest Premiere version first (27.0 before 26.0 before 9.0)", () => {
  const h = home({ "9.0": "", "26.0": "", "27.0": "" });
  assert.deepEqual(prefsFiles(h).map((f) => f.split("/").at(-3)), ["27.0", "26.0", "9.0"]);
  assert.deepEqual(prefsFiles(join(h, "nowhere")), []);
});

test("Media Intelligence: read, turned off in place, the file kept once as a backup, added when missing", () => {
  const h = home({ "27.0": `\t\t\t<${MEDIA_INTELLIGENCE}>true</${MEDIA_INTELLIGENCE}>\n`, "26.0": "" });
  const [f27, f26] = prefsFiles(h);
  assert.equal(mediaIntelligenceOn(h), true);
  assert.equal(setPref(f27, MEDIA_INTELLIGENCE, "false"), true);
  assert.equal(readPref(f27, MEDIA_INTELLIGENCE), "false");
  assert.equal(mediaIntelligenceOn(h), false, "read again after the file changed");
  assert.match(readFileSync(f27 + ".pre-motion.bak", "utf8"), />true</, "the backup is the file before");
  assert.equal(setPref(f27, MEDIA_INTELLIGENCE, "false"), false, "nothing to change");
  // the rest of the file is untouched
  assert.equal(readPref(f27, "BE.Prefs.Audio.AutoPeakGeneration"), "true");
  // a file that doesn't set it (Premiere's default: on) gets it added inside Properties
  assert.equal(readPref(f26, MEDIA_INTELLIGENCE), undefined);
  assert.equal(setPref(f26, MEDIA_INTELLIGENCE, "false"), true);
  assert.equal(readPref(f26, MEDIA_INTELLIGENCE), "false");
  assert.match(readFileSync(f26, "utf8"), new RegExp(`${MEDIA_INTELLIGENCE.replace(/\./g, "\\.")}>false<.*\\n\\s*</Properties>`));
  assert.ok(existsSync(f26 + ".pre-motion.bak"));
  assert.equal(mediaIntelligenceOn(join(h, "nowhere")), undefined);
});
