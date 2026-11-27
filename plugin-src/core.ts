// Shared by every plugin file: Premiere modules, errors, lookups, transactions, result shapes.
// The plugin is several script files (no imports) joined in order by scripts/build-plugin.ts into
// plugin/js/main.js; test/plugin-harness.ts runs that same file in a vm with a fake Premiere.

const PLUGIN_VERSION = "0.8.0";
const SCAN_MS = 2000;
const RETRY_MS = 10000;

const ppro = require("premierepro");
const uxp = require("uxp");
const ufs = require("fs");
const uos = require("os");
const C = ppro.Constants;

// ---------------------------------------------------------------- errors

interface ToolErr {
  code: string;
  message: string;
  hint?: string;
}

function fail(code: string, message: string, hint?: string): never {
  const e: ToolErr = hint ? { code, message, hint } : { code, message };
  throw e;
}

function toErr(e: unknown): ToolErr {
  const o = e as { code?: unknown; message?: unknown } | null;
  if (o && typeof o.code === "string" && typeof o.message === "string") return o as ToolErr;
  const message = o && typeof o.message === "string" ? o.message : String(e);
  if (/modal|dialog is open|busy/i.test(message)) {
    return { code: "BUSY", message, hint: "Premiere is showing a dialog or is busy (export, import). Finish or cancel it, then retry." };
  }
  return { code: "PR_ERROR", message };
}

// ---------------------------------------------------------------- helpers

const round = (n: number, k = 1000) => Math.round(n * k) / k;
const secs = (t: TickTime) => round(t.seconds);
const lower = (s: string) => s.toLowerCase();

async function activeProject(): Promise<Project> {
  const p = await ppro.Project.getActiveProject();
  if (!p) fail("NOT_FOUND", "No project is open in Premiere.", "Open one with open_project, or ask the user to open or create one.");
  return p;
}

async function findSequence(p: Project, id: string | undefined): Promise<Sequence> {
  if (id === undefined) {
    const s = await p.getActiveSequence();
    if (!s) fail("NOT_FOUND", "No sequence is active.", "create_sequence makes one; get_project lists the sequences (set_sequence activate opens one).");
    return s;
  }
  const s = (await p.getSequences()).find((x) => x.guid.toString() === id);
  if (!s) fail("NOT_FOUND", `No sequence has id ${id}.`, "get_project lists the sequences and their ids.");
  return s;
}

async function frameRate(seq: Sequence): Promise<FrameRate> {
  return (await seq.getSettings()).getVideoFrameRate();
}

/** A timeline time snapped to the sequence's frames (edits between frames make Premiere misbehave). */
function tickAt(s: number, rate?: FrameRate): TickTime {
  const t = ppro.TickTime.createWithSeconds(s);
  return rate ? t.alignToNearestFrame(rate) : t;
}

/**
 * Waits between tries when Premiere says objects are "no longer valid". Usually that clears in well under a
 * second after a transaction, but at times (seen live, 27.0, no trigger found: not a count of objects or markers)
 * Premiere refuses new actions for seconds; waiting rides it out. About 8 s in all, and 16 s for a whole command.
 */
const BACKOFF = [60, 120, 250, 500, 1000, 2000, 4000];
const COMMAND_BACKOFF = [100, 250, 500, 1000, 2000, 4000, 8000];

/** Transactions committed so far, by any command: a command that failed before committing any changed nothing. */
let commits = 0;

/**
 * Runs a command. Right after a transaction Premiere briefly says even freshly looked-up objects are "no longer
 * valid" (seen live, 27.0: the first read of a command sent straight after another one). A command that failed
 * that way before committing anything changed nothing, so it runs again a moment later. An error after some of its
 * changes were made says so, so it isn't simply sent again (which would do them twice).
 */
async function runCommand(fn: (a: Args) => Promise<unknown>, args: Args): Promise<unknown> {
  for (let i = 0; ; i++) {
    const before = commits;
    try {
      return await fn(args);
    } catch (e) {
      const err = toErr(e);
      const made = commits - before;
      if (!made && i < COMMAND_BACKOFF.length && /no longer valid/i.test(err.message)) {
        await new Promise((r) => setTimeout(r, COMMAND_BACKOFF[i]));
        continue;
      }
      if (made) fail(err.code, `${err.message} (Premiere had already made ${made} change${made > 1 ? "s" : ""} for this call)`, `Part of it was done: read the result's target again (get_sequence, get_clip) before retrying. ${err.hint ?? ""}`.trim());
      throw e;
    }
  }
}

/** Makes actions under the project lock (required since 26.3) and commits them as one undo step. make() may
 * return no actions: nothing to do. Right after a transaction Premiere briefly says objects are "no longer valid",
 * even freshly looked-up ones (seen live, 27.0: a parameter between two commits of set_param). That throws while
 * make() builds the actions, before executeTransaction, so nothing was applied and they are built again a moment
 * later. An error from the transaction itself is never retried. */
async function commit(p: Project, name: string, make: () => Action[]): Promise<void> {
  for (let i = 0; ; i++) {
    let ok = false;
    let empty = false;
    let started = false;
    let error: { e: unknown } | null = null;
    p.lockedAccess(() => {
      try {
        const actions = make();
        if (!actions.length) {
          empty = true;
          return;
        }
        started = true;
        ok = p.executeTransaction((ca) => {
          for (const a of actions) ca.addAction(a);
        }, "MCP: " + name);
        if (ok) commits++;
      } catch (e) {
        error = { e };
      }
    });
    if (error) {
      const e = (error as { e: unknown }).e;
      if (!started && i < BACKOFF.length && /no longer valid/i.test(toErr(e).message)) {
        await new Promise((r) => setTimeout(r, BACKOFF[i]));
        continue;
      }
      throw e;
    }
    if (!empty && !ok) fail("PR_ERROR", `Premiere did not apply ${name}.`, "Nothing changed. Check the arguments against get_sequence (clip ids move after edits), then retry.");
    return;
  }
}

/** Runs a read again when Premiere says an object is no longer valid: right after a transaction it briefly
 * invalidates objects while it updates (seen live, 26.5; a retry a moment later succeeds; at times seconds later,
 * 27.0). Reads only. */
async function settled<T>(read: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (i >= BACKOFF.length || !/no longer valid/i.test(toErr(e).message)) throw e;
      await new Promise((r) => setTimeout(r, BACKOFF[i]));
    }
  }
}

// ---------------------------------------------------------------- tracks and clips

type Clip = VideoClipTrackItem | AudioClipTrackItem;
type Track = VideoTrack | AudioTrack;

interface TrackRef {
  kind: "V" | "A";
  /** 0-based, as the API counts. */
  index: number;
}

interface ClipAt {
  id: string;
  track: TrackRef;
  item: Clip;
  start: number;
  end: number;
}

function parseTrack(id: string): TrackRef {
  const m = /^([VA])(\d+)$/i.exec(id);
  if (!m || Number(m[2]) < 1) fail("BAD_ARGS", `"${id}" is not a track.`, 'Tracks are "V1", "V2"... and "A1", "A2"...');
  return { kind: m[1].toUpperCase() as "V" | "A", index: Number(m[2]) - 1 };
}

const trackName = (t: TrackRef) => `${t.kind}${t.index + 1}`;

async function trackCount(seq: Sequence, kind: "V" | "A"): Promise<number> {
  return kind === "V" ? seq.getVideoTrackCount() : seq.getAudioTrackCount();
}

async function getTrack(seq: Sequence, t: TrackRef): Promise<Track> {
  const n = await trackCount(seq, t.kind);
  if (t.index >= n) fail("NOT_FOUND", `The sequence has no track ${trackName(t)} (it has ${t.kind}1-${t.kind}${n}).`, "get_sequence lists the tracks.");
  return t.kind === "V" ? seq.getVideoTrack(t.index) : seq.getAudioTrack(t.index);
}

/**
 * Maps over a list one Premiere request at a time, never several at once. Premiere 27 crashed (seen live: an
 * invalid access in its scripting layer while handing a request's result back, dvascripting ProcessPromiseQueue)
 * under heavy scripting with many requests in flight; Promise.all over Premiere calls is not used in the plugin
 * (static test).
 */
async function inOrder<T, U>(list: readonly T[], f: (x: T, i: number) => Promise<U>): Promise<U[]> {
  const out: U[] = [];
  for (const [i, x] of list.entries()) out.push(await f(x, i));
  return out;
}

/** A track's clips left to right, with their timeline span. */
async function trackClips(track: Track, t: TrackRef): Promise<ClipAt[]> {
  const items = track.getTrackItems(C.TrackItemType.CLIP, false) as Clip[];
  const spans = await inOrder(items, async (item) => ({ item, start: secs(await item.getStartTime()), end: secs(await item.getEndTime()) }));
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return spans.map((s, i) => ({ ...s, id: `${t.kind}${t.index + 1}.${i + 1}`, track: t }));
}

async function findClip(seq: Sequence, id: string): Promise<ClipAt> {
  const m = /^([VA]\d+)\.(\d+)$/i.exec(id);
  if (!m) fail("BAD_ARGS", `"${id}" is not a clip id.`, 'Clip ids are like "V1.2": track V1, 2nd clip from the left.');
  const t = parseTrack(m[1]);
  const clips = await trackClips(await getTrack(seq, t), t);
  const c = clips[Number(m[2]) - 1];
  if (!c) fail("NOT_FOUND", `Track ${trackName(t)} has no clip ${id} (it has ${clips.length}).`, "Clip ids are positions and change after edits: read get_sequence again.");
  return c;
}

async function findClips(seq: Sequence, ids: string[]): Promise<ClipAt[]> {
  const out: ClipAt[] = [];
  for (const id of ids) {
    const c = await findClip(seq, id);
    if (out.some((x) => x.id === c.id)) fail("BAD_ARGS", `Clip ${c.id} is listed twice.`);
    out.push(c);
  }
  return out;
}

async function clipInfo(c: ClipAt): Promise<Record<string, unknown>> {
  const it = c.item;
  const name = await it.getName();
  const inP = await it.getInPoint();
  const outP = await it.getOutPoint();
  const speed = await it.getSpeed();
  const disabled = await it.isDisabled();
  const selected = await it.getIsSelected();
  const adjustment = await it.isAdjustmentLayer().catch(() => false);
  const reversed = await it.isSpeedReversed().catch(() => 0);
  const item = await it.getProjectItem().catch(() => null);
  const o: Record<string, unknown> = { id: c.id, name, start: c.start, end: c.end, in: secs(inP), out: secs(outP) };
  if (item) o.item_id = item.getId();
  if (Math.abs(speed - 1) > 1e-6) o.speed = round(speed, 1000);
  if (reversed) o.reversed = true;
  if (disabled) o.enabled = false;
  if (selected) o.selected = true;
  if (adjustment) o.adjustment = true;
  return o;
}

/** Tracks top to bottom as Premiere shows them (Vn..V1, then A1..An), each with its clips. */
async function listTracks(seq: Sequence, only?: TrackRef[], from?: number, to?: number): Promise<Record<string, unknown>[]> {
  const nv = await seq.getVideoTrackCount();
  const na = await seq.getAudioTrackCount();
  const refs: TrackRef[] = [];
  for (let i = nv - 1; i >= 0; i--) refs.push({ kind: "V", index: i });
  for (let i = 0; i < na; i++) refs.push({ kind: "A", index: i });
  const out: Record<string, unknown>[] = [];
  for (const t of refs) {
    if (only && !only.some((o) => o.kind === t.kind && o.index === t.index)) continue;
    const track = await getTrack(seq, t);
    const o: Record<string, unknown> = { id: trackName(t) };
    if (track.name && track.name !== `${t.kind === "V" ? "Video" : "Audio"} ${t.index + 1}`) o.name = track.name;
    if (await track.isMuted()) o.muted = true;
    const clips = (await trackClips(track, t)).filter((c) => (from === undefined || c.end > from) && (to === undefined || c.start < to));
    o.clips = await inOrder(clips, clipInfo);
    if (t.kind === "V") {
      // Transitions come back as null items (seen live, 26.5): only their number is known.
      const n = track.getTrackItems(C.TrackItemType.TRANSITION, false).length;
      if (n) o.transitions = n;
    }
    out.push(o);
  }
  return out;
}

/** The tracks an edit touched, as they are now: edits return these so the model has the new clip ids. */
async function changed(seq: Sequence, refs: TrackRef[], extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const uniq = refs.filter((t, i) => refs.findIndex((u) => u.kind === t.kind && u.index === t.index) === i);
  return { ...extra, tracks: await settled(() => listTracks(seq, uniq)) };
}

// ---------------------------------------------------------------- project items

type ItemKind = "bin" | "clip" | "sequence";

async function kindOf(item: ProjectItem): Promise<ItemKind> {
  const PI = ppro.ProjectItem;
  const t = item.type as unknown;
  if (t !== undefined && t !== null && PI.TYPE_BIN !== undefined) {
    if (t === PI.TYPE_BIN || t === PI.TYPE_ROOT) return "bin";
  } else {
    // No item.type: a bin is the item a ClipProjectItem cast can't read.
    try {
      await ppro.ClipProjectItem.cast(item).getContentType();
    } catch {
      return "bin";
    }
  }
  try {
    return (await ppro.ClipProjectItem.cast(item).isSequence()) ? "sequence" : "clip";
  } catch {
    return "clip";
  }
}

async function itemInfo(item: ProjectItem, kind: ItemKind): Promise<Record<string, unknown>> {
  const o: Record<string, unknown> = { id: item.getId(), name: item.name, kind };
  if (kind !== "clip") return o;
  const c = ppro.ClipProjectItem.cast(item);
  try {
    const path = await c.getMediaFilePath();
    if (path) o.path = path;
    if (await c.isOffline()) o.offline = true;
    const media = await c.getMedia();
    const d = typeof media.getDuration === "function" ? media.getDuration() : await media.duration;
    if (d && d.seconds > 0) o.duration = secs(d);
  } catch {
    // a synthetic item (bars, colour matte) has no media file
  }
  return o;
}

/** Bins listed down to maxDepth; at most budget.left items, the rest counted in budget.skipped. */
async function listItems(folder: FolderItem, depth: number, maxDepth: number, budget: { left: number; skipped: number }): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const item of await folder.getItems()) {
    if (budget.left <= 0) {
      budget.skipped++;
      continue;
    }
    budget.left--;
    const kind = await kindOf(item);
    const o = await itemInfo(item, kind);
    if (kind === "bin") {
      const bin = ppro.FolderItem.cast(item);
      if (depth < maxDepth) o.items = await listItems(bin, depth + 1, maxDepth, budget);
      else o.item_count = (await bin.getItems()).length;
    }
    out.push(o);
  }
  return out;
}

interface Found {
  item: ProjectItem;
  parent: FolderItem;
  kind: ItemKind;
}

async function findItem(p: Project, id: string): Promise<Found> {
  const walk = async (folder: FolderItem): Promise<Found | null> => {
    for (const item of await folder.getItems()) {
      const kind = await kindOf(item);
      if (item.getId() === id) return { item, parent: folder, kind };
      if (kind === "bin") {
        const inner = await walk(ppro.FolderItem.cast(item));
        if (inner) return inner;
      }
    }
    return null;
  };
  const f = await walk(await p.getRootItem());
  if (!f) fail("NOT_FOUND", `No project item has id ${id}.`, "get_project lists the items and their ids.");
  return f;
}

async function findBin(p: Project, id: string | undefined): Promise<FolderItem> {
  if (id === undefined) return p.getRootItem();
  const f = await findItem(p, id);
  if (f.kind !== "bin") fail("BAD_ARGS", `Item ${id} (${f.item.name}) is a ${f.kind}, not a bin.`, "get_project shows the bins (kind bin).");
  return ppro.FolderItem.cast(f.item);
}

async function clipItem(p: Project, id: string): Promise<{ found: Found; clip: ClipProjectItem }> {
  const found = await findItem(p, id);
  if (found.kind === "bin") fail("BAD_ARGS", `Item ${id} (${found.item.name}) is a bin.`, "Pass a clip or sequence item.");
  return { found, clip: ppro.ClipProjectItem.cast(found.item) };
}

/** A constant from a Premiere enum by snake_case name (magenta -> MAGENTA); fails with the valid names. */
function constant(group: string, name: string): number {
  const table = (C as unknown as Record<string, Record<string, number>>)[group];
  if (!table) fail("UNSUPPORTED", `This Premiere has no Constants.${group}.`, "Use run_script for this, and report it: the tool needs updating.");
  const key = name.toUpperCase();
  if (!(key in table)) fail("BAD_ARGS", `Unknown ${group} "${name}".`, "Valid: " + Object.keys(table).map(lower).join(", "));
  return table[key];
}

// ---------------------------------------------------------------- commands (each file adds its own)

type Args = Record<string, any>;

const commands: Record<string, (a: Args) => Promise<unknown>> = {};
