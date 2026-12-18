// Every setting the server reads from the environment, in one place.
import { readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

export const VERSION = pkg.version;

/** The checkout this server runs from (src/ or dist/ is one level down). */
export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

/** The update check (src/update.ts): once a day, GitHub's release tags; PRE_MOTION_UPDATE_CHECK=0 turns it off. */
export const UPDATE_CHECK = process.env.PRE_MOTION_UPDATE_CHECK !== "0";
export const UPDATE_URL = process.env.PRE_MOTION_UPDATE_URL || "https://api.github.com/repos/dha-aa/pre-motion/tags?per_page=100";
/** Its cached answer, which the panel reads too. */
export const UPDATE_CACHE = process.env.PRE_MOTION_UPDATE_CACHE || join(homedir(), ".pre-motion", "update.json");

/** Where each running server writes `<pid>.json` ({port, token}); the plugin reads this folder to find servers. */
export const BRIDGE_DIR = process.env.PRE_MOTION_BRIDGE_DIR || join(homedir(), ".pre-motion", "bridges");

/** Where the titles tool writes the FCP XML it has Premiere import (kept: the import refers to nothing in it after). */
export const TITLES_DIR = process.env.PRE_MOTION_TITLES_DIR || join(homedir(), ".pre-motion", "titles");

/** While a call runs, `<pid>.json` here says so ({pid, cmd, since}): other plugins editing the same timeline can
 * pause meanwhile. A file older than a few minutes is left from a crash. */
export const BUSY_DIR = process.env.PRE_MOTION_BUSY_DIR || join(homedir(), ".pre-motion", "busy");

/** Folders path arguments may point into (default: home, the temp folder and /Applications for presets). */
export const ALLOWED_DIRS = (process.env.PRE_MOTION_ALLOWED_DIRS || [homedir(), tmpdir(), "/Applications"].join(delimiter))
  .split(delimiter)
  .filter(Boolean)
  .map((d) => resolve(d));

/** How long one command may run in Premiere before the server gives up on it (the plugin then stops it). */
export const TIMEOUT_MS = Number(process.env.PRE_MOTION_TIMEOUT_MS) || 60_000;

/** The same while Premiere's Media Intelligence is on (patient mode): while it analyses new media Premiere refuses
 * changes for up to ~30 s at a time, and a command can make several changes. */
export const PATIENT_TIMEOUT_MS = Number(process.env.PRE_MOTION_PATIENT_TIMEOUT_MS) || 120_000;

/** Exports render in the foreground: they get longer. */
export const EXPORT_TIMEOUT_MS = Number(process.env.PRE_MOTION_EXPORT_TIMEOUT_MS) || 30 * 60_000;

/** How long a call waits for the plugin to (re)connect before failing with BRIDGE_DOWN. The panel looks for servers
 * every 2 s and tries a dropped connection again after 10 s (plugin-src/core.ts SCAN_MS, RETRY_MS): 12 s covers both.
 * At 4 s, half the BRIDGE_DOWN errors seen in real use were gone by the next call. */
export const CONNECT_WAIT_MS = Number(process.env.PRE_MOTION_CONNECT_WAIT_MS) || 12_000;

/** get_project says once a session when Premiere's Media Intelligence is on (read from its preferences file);
 * PRE_MOTION_PREMIERE_PREFS=0 turns that off (the tests do: they must not depend on this computer's Premiere). */
export const PREMIERE_PREFS_CHECK = process.env.PRE_MOTION_PREMIERE_PREFS !== "0";

/** Changes wait until Premiere accepts them (the plugin checks first); PRE_MOTION_WAIT_READY=0 sends them at once. */
export const WAIT_READY = process.env.PRE_MOTION_WAIT_READY !== "0";

/** run_script is off unless this is set: it runs any code inside Premiere. */
export const ALLOW_SCRIPT = process.env.PRE_MOTION_ALLOW_SCRIPT === "1";

/** Text results longer than this are replaced by an error (they would flood the model's context). */
export const CHARACTER_LIMIT = 25_000;

/** The plugin build this server ships with (plugin/js/build.json); a different one in Premiere means a missed reload. */
export const PLUGIN_BUILD: string | undefined = (() => {
  try {
    return (JSON.parse(readFileSync(new URL("../plugin/js/build.json", import.meta.url), "utf8")) as { build?: string }).build;
  } catch {
    return undefined;
  }
})();

/** Adobe's Premiere UXP reference (AdobeDocs/uxp-premiere-pro): page list, raw pages, local cache. */
export const DOCS = {
  treeUrl: process.env.PRE_MOTION_DOCS_TREE_URL || "https://api.github.com/repos/AdobeDocs/uxp-premiere-pro/git/trees/main?recursive=1",
  rawBase: process.env.PRE_MOTION_DOCS_RAW_URL || "https://raw.githubusercontent.com/AdobeDocs/uxp-premiere-pro/main",
  dir: process.env.PRE_MOTION_DOCS_DIR || join(homedir(), ".pre-motion", "docs"),
};

/** The newest installed app whose folder in appsDir is "<prefix> <year>" (e.g. Adobe Premiere Pro 2027), as the
 * path of its bundle's Contents folder; undefined when none is installed. */
function newestApp(appsDir: string, prefix: string): string | undefined {
  let names: string[] = [];
  try {
    names = readdirSync(appsDir);
  } catch {
    return undefined;
  }
  const year = (n: string) => Number(n.slice(prefix.length + 1));
  const name = names.filter((n) => n.startsWith(prefix + " ") && /^\d{4}$/.test(n.slice(prefix.length + 1))).sort((a, b) => year(b) - year(a))[0];
  return name && join(appsDir, name, `${name}.app`, "Contents");
}

/**
 * Where find_presets looks by default: the newest Premiere's sequence presets and stock .mogrt templates, the
 * newest Media Encoder's export presets, and the user's Adobe documents. Found by year so a new Premiere (2027
 * after 2026) needs no change here.
 */
export function defaultPresetDirs(appsDir = "/Applications", home = homedir()): string[] {
  const pr = newestApp(appsDir, "Adobe Premiere Pro");
  const ame = newestApp(appsDir, "Adobe Media Encoder");
  return [
    ...(ame ? [join(ame, "MediaIO", "systempresets")] : []),
    ...(pr ? [join(pr, "Settings", "SequencePresets"), join(pr, "Essential Graphics")] : []),
    join(home, "Documents", "Adobe"),
  ];
}

/** Folders searched for export (.epr) and sequence (.sqpreset) presets and .mogrt templates. */
export const PRESET_DIRS = (process.env.PRE_MOTION_PRESET_DIRS ? process.env.PRE_MOTION_PRESET_DIRS.split(delimiter) : defaultPresetDirs()).filter(Boolean);

/** Folder for frames the server asks Premiere to write (preview_frame). */
export const TEMP_DIR = join(tmpdir(), "pre-motion");
