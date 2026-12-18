// Turns Premiere's Media Intelligence (background analysis of imported media) off or on, or says which it is.
// While it analyses, Premiere refuses scripted changes for 4-30 s at a time: pre-motion's calls stall and time out.
// Premiere must be closed: it rewrites its preferences while open and on quit.
//
//   node scripts/media-intelligence.ts [status | off | on] [--if-closed]
//
// --if-closed: when Premiere is open, say so and exit 0 (the installer uses it). Every Premiere version's profiles
// are changed; each file is backed up once next to it (.pre-motion.bak).
import { MEDIA_INTELLIGENCE, premiereRunning, prefsFiles, readPref, setPref } from "../src/premiere-prefs.ts";

const action = process.argv[2] ?? "status";
if (!["status", "off", "on"].includes(action)) {
  console.log("Usage: node scripts/media-intelligence.ts [status | off | on] [--if-closed]");
  process.exit(2);
}
const files = prefsFiles();
if (!files.length) {
  console.log("No Premiere preferences found (Documents/Adobe/Premiere Pro/<version>/Profile-*): open Premiere once, quit it, then run this again.");
  process.exit(action === "status" ? 0 : 1);
}
const state = (f: string) => (readPref(f, MEDIA_INTELLIGENCE) === "false" ? "off" : "on");
if (action === "status") {
  for (const f of files) console.log(`Media Intelligence ${state(f)}: ${f}`);
  process.exit(0);
}
if (premiereRunning()) {
  console.log(
    `Premiere is open: quit it first (it rewrites its preferences), then run this again. Or in Premiere: Settings > Media Intelligence.${process.argv.includes("--if-closed") ? " Media Intelligence left as it is." : ""}`,
  );
  process.exit(process.argv.includes("--if-closed") ? 0 : 1);
}
for (const f of files) {
  const changed = setPref(f, MEDIA_INTELLIGENCE, action === "off" ? "false" : "true");
  console.log(`Media Intelligence ${action}${changed ? "" : " (already)"}: ${f}`);
}
if (action === "off") console.log("New clips won't be analysed for Premiere's visual search; turn it back on with: node scripts/media-intelligence.ts on");
