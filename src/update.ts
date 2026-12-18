// Is a newer pre-motion released? (Ported from ae-motion.) Releases are git tags vX.Y.Z on GitHub. The check runs at
// most once a day, in the background, with a short timeout, and never throws: a failed check means "unknown". The
// answer is cached in ~/.pre-motion/update.json, where the panel reads it too. PRE_MOTION_UPDATE_CHECK=0 turns it off.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { REPO_ROOT, UPDATE_CACHE, UPDATE_CHECK, UPDATE_URL, VERSION } from "./config.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 4000;

export interface UpdateInfo {
  current: string;
  /** The newest released version, or null when unknown. */
  latest: string | null;
  update_available: boolean;
  checked_at: string | null;
  /** How to update, when there is one. */
  how?: string;
  error?: string;
}

interface Cache {
  checked_at: string;
  latest: string | null;
  current: string;
}

/** "v1.2.3" / "1.2.3" as numbers, or null. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a > b for x.y.z versions (2.10.0 > 2.9.1). */
export function isNewer(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newest vX.Y.Z of a list of tag names; others are ignored. */
export function latestTag(tags: string[]): string | undefined {
  let best: string | undefined;
  for (const t of tags) if (/^v\d+\.\d+\.\d+$/.test(t.trim()) && (!best || isNewer(t, best))) best = t.trim();
  return best;
}

export const updateCommand = () =>
  `cd "${REPO_ROOT}" && npm run update (checks out the newest release and runs the installer), then reload the Pre Motion plugin (UXP Developer Tools > Reload) and restart the MCP client`;

function readCache(): Cache | null {
  try {
    return JSON.parse(readFileSync(UPDATE_CACHE, "utf8")) as Cache;
  } catch {
    return null;
  }
}

function writeCache(c: Cache): void {
  try {
    mkdirSync(dirname(UPDATE_CACHE), { recursive: true });
    writeFileSync(UPDATE_CACHE, JSON.stringify(c));
  } catch {
    // a read-only home only loses the cache
  }
}

function toInfo(latest: string | null, checkedAt: string | null, error?: string): UpdateInfo {
  const available = latest !== null && isNewer(latest, VERSION);
  return { current: VERSION, latest, update_available: available, checked_at: checkedAt, ...(available ? { how: updateCommand() } : {}), ...(error ? { error } : {}) };
}

/** The newest release tag on GitHub (its tags API; the repository is public). */
async function fetchLatest(): Promise<string> {
  const r = await fetch(UPDATE_URL, { headers: { accept: "application/vnd.github+json", "user-agent": `pre-motion/${VERSION}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const tag = latestTag(((await r.json()) as Array<{ name: string }>).map((t) => t.name));
  if (!tag) throw new Error("No release tags (vX.Y.Z) yet");
  return tag.replace(/^v/, "");
}

let inflight: Promise<UpdateInfo> | null = null;

/** Checks for a newer release: the day's cached answer (made by this version) unless force. null when turned off. */
export function checkForUpdates(force = false): Promise<UpdateInfo | null> {
  if (!UPDATE_CHECK) return Promise.resolve(null);
  const cached = readCache();
  if (!force && cached && cached.current === VERSION && Date.now() - Date.parse(cached.checked_at) < DAY_MS) return Promise.resolve(toInfo(cached.latest, cached.checked_at));
  inflight ??= fetchLatest()
    .then((latest) => {
      const checkedAt = new Date().toISOString();
      writeCache({ checked_at: checkedAt, latest, current: VERSION });
      return toInfo(latest, checkedAt);
    })
    .catch((e: unknown) => toInfo(cached?.latest ?? null, cached?.checked_at ?? null, e instanceof Error ? e.message : String(e)))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** The last known answer, without waiting or the network (get_project's note). */
export function knownUpdate(): UpdateInfo | null {
  if (!UPDATE_CHECK) return null;
  const c = readCache();
  return c ? toInfo(c.latest, c.checked_at) : null;
}
