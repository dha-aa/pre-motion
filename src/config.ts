// Every setting the server reads from the environment, in one place.
import { readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

export const VERSION = pkg.version;

/** Where each running server writes `<pid>.json` ({port, token}); the plugin reads this folder to find servers. */
export const BRIDGE_DIR = process.env.PRE_MOTION_BRIDGE_DIR || join(homedir(), ".pre-motion", "bridges");

/** Folders path arguments may point into (default: home, the temp folder and /Applications for presets). */
export const ALLOWED_DIRS = (process.env.PRE_MOTION_ALLOWED_DIRS || [homedir(), tmpdir(), "/Applications"].join(delimiter))
  .split(delimiter)
  .filter(Boolean)
  .map((d) => resolve(d));

/** How long one command may run in Premiere before the server gives up on it. */
export const TIMEOUT_MS = Number(process.env.PRE_MOTION_TIMEOUT_MS) || 60_000;

/** Exports render in the foreground: they get longer. */
export const EXPORT_TIMEOUT_MS = Number(process.env.PRE_MOTION_EXPORT_TIMEOUT_MS) || 30 * 60_000;

/** How long a call waits for the plugin to (re)connect before failing with BRIDGE_DOWN. */
export const CONNECT_WAIT_MS = Number(process.env.PRE_MOTION_CONNECT_WAIT_MS) || 4_000;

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
