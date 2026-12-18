// Premiere's own preferences file, for the setting the API can't reach: Media Intelligence's analysis of imported
// media. AppPreference takes only three keys ("Current preference key is not valid!" for any other, seen live 27.0),
// so the file is edited instead, while Premiere is closed: it rewrites the file while open and on quit.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Media Intelligence analyses every imported clip with Core ML in the background; while it runs Premiere refuses
 * scripted changes for 4-30 s at a time (measured 27.0: 20 keyframe calls 325 s with it on, 0.09 s off). */
export const MEDIA_INTELLIGENCE = "BE.Prefs.MediaIntelligence.AnalyzeImportedMediaForMISO";

const PREFS_NAME = "Adobe Premiere Pro Prefs";

/** Every profile's preferences file, the newest Premiere version first (Documents/Adobe/Premiere Pro/<version>/Profile-<user>). */
export function prefsFiles(home = homedir()): string[] {
  const root = join(home, "Documents", "Adobe", "Premiere Pro");
  let versions: string[] = [];
  try {
    versions = readdirSync(root).filter((v) => /^\d+(\.\d+)*$/.test(v));
  } catch {
    return [];
  }
  const num = (v: string) => v.split(".").map(Number);
  versions.sort((a, b) => {
    const [x, y] = [num(a), num(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  });
  const out: string[] = [];
  for (const v of versions) {
    let profiles: string[] = [];
    try {
      profiles = readdirSync(join(root, v)).filter((p) => p.startsWith("Profile-"));
    } catch {
      continue;
    }
    for (const p of profiles) {
      const f = join(root, v, p, PREFS_NAME);
      if (existsSync(f)) out.push(f);
    }
  }
  return out;
}

const tag = (key: string) => new RegExp(`<${key.replace(/\./g, "\\.")}>([^<]*)</${key.replace(/\./g, "\\.")}>`);

/** A preference's value as the file has it, or undefined when the file doesn't set it. */
export function readPref(file: string, key: string): string | undefined {
  return tag(key).exec(readFileSync(file, "utf8"))?.[1];
}

/** Sets a preference in the file (added to the first Properties block when missing); the file as it was is kept
 * once next to it (.pre-motion.bak). Returns whether anything changed. */
export function setPref(file: string, key: string, value: string): boolean {
  const text = readFileSync(file, "utf8");
  const m = tag(key).exec(text);
  if (m && m[1] === value) return false;
  let next: string;
  if (m) next = text.replace(tag(key), `<${key}>${value}</${key}>`);
  else {
    const at = text.indexOf("</Properties>");
    if (at < 0) throw new Error(`${file} has no Properties block: not a Premiere preferences file?`);
    next = `${text.slice(0, at)}\t<${key}>${value}</${key}>\n\t\t${text.slice(at)}`;
  }
  const backup = file + ".pre-motion.bak";
  if (!existsSync(backup)) copyFileSync(file, backup);
  writeFileSync(file, next);
  return true;
}

/** Whether Premiere Pro is running (it would overwrite an edited preferences file). */
export function premiereRunning(): boolean {
  try {
    if (process.platform === "win32") return /Adobe Premiere Pro\.exe/i.test(execFileSync("tasklist", { encoding: "utf8" }));
    execFileSync("pgrep", ["-f", "Adobe Premiere Pro [0-9]{4}\\.app/Contents/MacOS/Adobe Premiere Pro [0-9]{4}$"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Media Intelligence in the newest Premiere's preferences: on (the default when the file doesn't say), off, or
 * undefined with no preferences file. Read again only when the file changed. */
let cache: { file: string; mtime: number; on: boolean } | undefined;
export function mediaIntelligenceOn(home = homedir()): boolean | undefined {
  const file = prefsFiles(home)[0];
  if (!file) return undefined;
  const mtime = statSync(file).mtimeMs;
  if (cache && cache.file === file && cache.mtime === mtime) return cache.on;
  const on = readPref(file, MEDIA_INTELLIGENCE) !== "false";
  cache = { file, mtime, on };
  return on;
}
