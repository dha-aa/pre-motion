// Registers the pre-motion server with Claude Desktop (claude_desktop_config.json) and Claude Code (user scope, every
// project). The installer runs this last; it changes only what is missing or out of date and keeps what the user
// added (other servers, app settings, the server's env). A failure never fails the install: it says what to do by
// hand instead. Ported from ae-motion.
//
//   node scripts/register.ts        PRE_MOTION_REGISTER=0 skips it
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const NAME = "pre-motion";

export interface ServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** Claude Desktop's config file: ~/Library/Application Support/Claude on macOS, %APPDATA%\Claude on Windows. */
export function desktopConfigPath(platform: string, home: string, appData?: string): string | null {
  if (platform === "darwin") return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (platform === "win32") return join(appData || join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return null;
}

/**
 * The first node on PATH as an absolute path. Claude Desktop starts from the Dock with a minimal PATH, so a bare
 * "node" would not find Homebrew or nvm installs; falls back to the node running this script.
 */
export function findNode(pathEnv: string, platform: string, fallback: string): string {
  const exe = platform === "win32" ? "node.exe" : "node";
  for (const dir of pathEnv.split(platform === "win32" ? ";" : ":")) {
    if (!dir) continue;
    const p = join(dir, exe);
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      // not here
    }
  }
  return fallback;
}

/**
 * Claude Desktop's config text with pre-motion set to command + args, keeping every other key, server and the
 * entry's own env. changed is false when it already matched. Throws on text that isn't a JSON object, so a file the
 * user broke by hand is never overwritten.
 */
export function mergeDesktopConfig(text: string | null, command: string, args: string[]): { text: string; changed: boolean } {
  const cfg: Record<string, unknown> = text && text.trim() ? JSON.parse(text) : {};
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error("not a JSON object");
  const servers = (cfg.mcpServers && typeof cfg.mcpServers === "object" ? cfg.mcpServers : {}) as Record<string, ServerEntry>;
  const old = servers[NAME];
  if (old && old.command === command && JSON.stringify(old.args) === JSON.stringify(args)) return { text: text as string, changed: false };
  servers[NAME] = { ...old, command, args };
  cfg.mcpServers = servers;
  return { text: JSON.stringify(cfg, null, 2) + "\n", changed: true };
}

function registerDesktop(serverJs: string): string {
  const file = desktopConfigPath(process.platform, homedir(), process.env.APPDATA);
  if (!file) return "Claude Desktop: not available on this platform, skipped.";
  if (!existsSync(dirname(file))) return "Claude Desktop: not installed, skipped (run node scripts/register.ts after installing it).";
  const node = findNode(process.env.PATH ?? "", process.platform, process.execPath);
  const text = existsSync(file) ? readFileSync(file, "utf8") : null;
  let merged;
  try {
    merged = mergeDesktopConfig(text, node, [serverJs]);
  } catch (e) {
    return `Claude Desktop: ${file} is not valid JSON (${(e as Error).message}); left it alone. Add pre-motion by hand (docs/setup.md).`;
  }
  if (!merged.changed) return "Claude Desktop: already registered.";
  // write next to it, then rename: the app reads this file too, and must never see half of it
  writeFileSync(file + ".tmp", merged.text);
  renameSync(file + ".tmp", file);
  return `Claude Desktop: registered in ${file} (restart Claude Desktop to load it).`;
}

/** Runs the claude CLI; on Windows it is claude.cmd, which needs a shell, so arguments are quoted for cmd. */
function claude(args: string[]): { status: number | null; out: string } {
  const win = process.platform === "win32";
  const r = win
    ? spawnSync(["claude", ...args.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a))].join(" "), { shell: true, encoding: "utf8" })
    : spawnSync("claude", args, { encoding: "utf8" });
  return { status: r.error ? null : r.status, out: ((r.stdout ?? "") + (r.stderr ?? "")).trim() };
}

function registerClaudeCode(serverJs: string): string {
  const manual = `claude mcp add -s user ${NAME} -- node "${serverJs}"`;
  if (claude(["--version"]).status !== 0) return `Claude Code: claude not found on PATH, skipped. To add it later: ${manual}`;
  // user-scope servers are the top-level mcpServers of ~/.claude.json (read only: the CLI does the writing)
  let old: ServerEntry | undefined;
  try {
    old = JSON.parse(readFileSync(join(homedir(), ".claude.json"), "utf8")).mcpServers?.[NAME];
  } catch {
    // none yet
  }
  if (old && old.command === "node" && JSON.stringify(old.args) === JSON.stringify([serverJs])) return "Claude Code: already registered (user scope).";
  if (old) claude(["mcp", "remove", "-s", "user", NAME]);
  const env = Object.entries(old?.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const r = claude(["mcp", "add", "-s", "user", NAME, ...env, "--", "node", serverJs]);
  if (r.status !== 0) return `Claude Code: claude mcp add failed (${r.out || "exit " + r.status}). Add it by hand: ${manual}`;
  return "Claude Code: registered at user scope (new sessions load it; in a running one: /mcp > pre-motion > Reconnect).";
}

function main(): number {
  if (process.env.PRE_MOTION_REGISTER === "0") {
    console.log("PRE_MOTION_REGISTER=0: not registering with Claude Desktop or Claude Code.");
    return 0;
  }
  const serverJs = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
  for (const [name, step] of [["Claude Desktop", registerDesktop], ["Claude Code", registerClaudeCode]] as const) {
    try {
      console.log(step(serverJs));
    } catch (e) {
      console.log(`${name}: ${(e as Error).message}`);
    }
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main();
