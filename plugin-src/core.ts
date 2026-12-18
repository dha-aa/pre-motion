// Shared by every plugin file: Premiere modules, errors, lookups, transactions, result shapes.
// The plugin is several script files (no imports) joined in order by scripts/build-plugin.ts into
// plugin/js/main.js; test/plugin-harness.ts runs that same file in a vm with a fake Premiere.

const PLUGIN_VERSION = "0.9.0";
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
 * Premiere refuses new actions for a while; waiting rides it out. Measured live (27.0, place_clip with a range
 * repeated): about 10 ms a call normally; refusals of 8-30 s now and then, after which everything works again (two
 * calls succeeded after 28.7 s of retries; one gave up at the old 8 s and Premiere took changes again 17 s later).
 * So about 30 s in all, inside the server's 60 s timeout (a cancelled command stops waiting: pause), and 16 s for a
 * whole command.
 */
const BACKOFF = [60, 120, 250, 500, 1000, 2000, 4000, 4000, 6000, 6000, 6000];
const COMMAND_BACKOFF = [100, 250, 500, 1000, 2000, 4000, 8000];
/** Tests shorten every wait (the fake has no real timing). */
let waitScale = 1;
/** Patient mode, set by the server (bridge.ts "mode"): Premiere's Media Intelligence is on, so changes get the whole
 * BACKOFF (~30 s); otherwise QUICK_TRIES (~8 s), so a real failure comes back sooner. */
let patient = false;
const QUICK_TRIES = 7;
/** Commits made when the running command started: after its first change, stopping halfway costs more than waiting
 * (a half-done edit on the user's timeline), so its later changes get the whole BACKOFF even in quick mode. Measured
 * live (27.0, Media Intelligence off): a fresh Premiere still refuses changes to a clip for 1-4 s+ now and then, and
 * ~8 s of retries ended remove_silence after 4 of 5 pieces. A server-side craft's steps come patient too. */
let callStart = 0;
const tries = () => (patient || current?.patient || commits > callStart ? BACKOFF.length : QUICK_TRIES);

/** When calls were held up by Premiere over 5 s (last 10 minutes): refusals build up over a long session, and a
 * Premiere restart clears most of it (measured: 22 of 24 refused, 7 of 24 after a restart). */
const heldUp: number[] = [];
let restartToldAt = 0;
const RESTART_WINDOW = 10 * 60_000;
function restartHint(heldS: number): string | undefined {
  const now = Date.now();
  if (heldS > 5 * waitScale) heldUp.push(now);
  while (heldUp.length && now - heldUp[0] > RESTART_WINDOW) heldUp.shift();
  if (heldUp.length < 3 || now - restartToldAt < RESTART_WINDOW) return undefined;
  restartToldAt = now;
  return `Premiere has held up ${heldUp.length} calls in 10 minutes. Refusals build up over a long session: suggest the user saves and restarts Premiere (measured: refused 22 of 24 times before a restart, 7 of 24 after).`;
}

/** Transactions committed so far, by any command: a command that failed before committing any changed nothing. */
let commits = 0;

/** The command running now (set by the queue, bridge.ts). The server cancels it when it stops waiting (its timeout):
 * the command then stops at its next wait or commit instead of holding the queue, which made every later call time
 * out too (seen in real use: runs of 11 timeouts, reads answered after 80-125 s). */
let current: { cancelled: boolean; ws?: unknown; id?: number; patient?: boolean } | null = null;

function stopIfCancelled(): void {
  if (current?.cancelled) {
    fail("TIMEOUT", "Stopped: the server stopped waiting for this call.", "Changes it made before stopping stay: read the target again (get_sequence, get_clip) before retrying.");
  }
}

/** What the running command waited on Premiere for (each step's name, once): a result that waited over 2 s says so,
 * so a slow call is explained and the step Premiere held up is known. */
let waitedOn: string[] = [];

/** Waits between tries; a cancelled command stops here. */
async function pause(ms: number, on = "a read"): Promise<void> {
  if (!waitedOn.includes(on)) waitedOn.push(on);
  await new Promise((r) => setTimeout(r, ms * waitScale));
  stopIfCancelled();
}

const noLongerValid = (e: unknown) => /no longer valid/i.test(toErr(e).message);

/**
 * Whether Premiere accepts changes now: an action on the active sequence's first clip is built and dropped
 * (building changes nothing, and it throws "no longer valid" while Premiere refuses changes). Measured live (27.0,
 * Media Intelligence on): refusals of 8-18 s about every 30 s, accepted in between, when a whole command takes
 * ~0.1 s. No project, sequence or clip: nothing to refuse.
 */
async function acceptsChanges(): Promise<boolean> {
  try {
    const p = await ppro.Project.getActiveProject();
    const seq = p ? await p.getActiveSequence() : null;
    if (!p || !seq) return true;
    let param: ComponentParam | null = null;
    for (const kind of ["V", "A"] as const) {
      const n = await trackCount(seq, kind);
      for (let i = 0; i < n && !param; i++) {
        const items = (kind === "V" ? await seq.getVideoTrack(i) : await seq.getAudioTrack(i)).getTrackItems(C.TrackItemType.CLIP, false) as Clip[];
        if (items.length) param = (await items[0].getComponentChain()).getComponentAtIndex(0).getParam(0);
      }
      if (param) break;
    }
    if (!param) return true;
    const probe = param;
    let ok = true;
    p.lockedAccess(() => {
      try {
        probe.createSetTimeVaryingAction(probe.isTimeVarying());
      } catch (e) {
        ok = !noLongerValid(e);
      }
    });
    return ok;
  } catch (e) {
    return !noLongerValid(e);
  }
}

/** Waits in the queue until Premiere accepts changes, before the command changes anything: a command stopped
 * halfway by a refusal left the timeline half-edited (remove_silence: the take deleted, its pieces not laid). Up to
 * ~10 s, ~45 s in patient mode; then BUSY with nothing changed. */
async function untilReady(): Promise<void> {
  const started = Date.now();
  const budget = patient || current?.patient ? 45_000 : 10_000; // a craft's steps wait like patient mode
  for (let step = 250; ; step = Math.min(step * 2, 2000)) {
    if (await acceptsChanges()) return;
    if (Date.now() - started > budget * waitScale) {
      fail(
        "BUSY",
        `Premiere is refusing changes right now (for ${round((Date.now() - started) / 1000, 10)} s): nothing was changed.`,
        "It may be analysing newly imported media (Media Intelligence), or another plugin may be editing the timeline. Try again in a minute.",
      );
    }
    await pause(step, "Premiere busy (before starting)");
  }
}

/**
 * Runs a command (changes: it changes the project, so it first waits until Premiere accepts changes). Right after a transaction Premiere briefly says even freshly looked-up objects are "no longer
 * valid" (seen live, 27.0: the first read of a command sent straight after another one). A command that failed
 * that way before committing anything changed nothing, so it runs again a moment later. An error after some of its
 * changes were made says so, so it isn't simply sent again (which would do them twice).
 */
async function runCommand(fn: (a: Args) => Promise<unknown>, args: Args, changes = false): Promise<unknown> {
  const started = Date.now();
  waitedOn = [];
  if (changes) await untilReady();
  const waited = (r: unknown) => {
    const s = (Date.now() - started) / 1000;
    const restart = waitedOn.length ? restartHint(s) : undefined;
    if (s > 2 && waitedOn.length && r && typeof r === "object" && !Array.isArray(r)) return { ...(r as object), waited: { s: round(s, 10), on: waitedOn, ...(restart ? { restart } : {}) } };
    return r;
  };
  for (let i = 0; ; i++) {
    const before = commits;
    callStart = commits;
    try {
      return waited(await fn(args));
    } catch (e) {
      const err = toErr(e);
      const made = commits - before;
      if (!made && i < COMMAND_BACKOFF.length && noLongerValid(e) && !current?.cancelled) {
        await pause(COMMAND_BACKOFF[i], "the whole call");
        continue;
      }
      const s = (Date.now() - started) / 1000;
      const busy = s > 2 && waitedOn.length ? ` Premiere refused changes for ${round(s, 10)} s (${waitedOn.join(", ")}): it may be analysing newly imported media (Media Intelligence), which ends by itself: read the target again, then retry in a minute.` : "";
      const restart = waitedOn.length ? restartHint(s) : undefined;
      const more = `${busy}${restart ? " " + restart : ""}`;
      if (made) fail(err.code, `${err.message} (Premiere had already made ${made} change${made > 1 ? "s" : ""} for this call)`, `Part of it was done: read the result's target again (get_sequence, get_clip) before retrying.${more} ${err.hint ?? ""}`.trim());
      if (more) fail(err.code, err.message, `${err.hint ?? ""}${more}`.trim());
      throw e;
    }
  }
}

/**
 * Makes actions under the project lock (required since 26.3) and commits them as one undo step. make() may return
 * no actions: nothing to do.
 *
 * Right after a transaction Premiere briefly says objects are "no longer valid", even freshly looked-up ones (seen
 * live, 27.0: a parameter between two commits of set_param). That throws while make() builds the actions, before
 * executeTransaction, so nothing was applied and they are built again a moment later. The objects make() uses must
 * be looked up again for that: an object Premiere called invalid stays invalid, so rebuilding from it fails every
 * time (in real use set_param's keyframes failed 45% of the time this way, after its first commit). refresh()
 * looks them up again before each new try; pass it whenever make() uses a clip, component, parameter or marker
 * read before the commit. An error from the transaction itself is never retried.
 */
async function commit(p: Project, name: string, make: () => Action[], refresh?: () => Promise<void>): Promise<void> {
  stopIfCancelled();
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
      // Without refresh() the same objects are used again: two quick tries (a make() that looks objects up itself),
      // then the error, so runCommand runs the whole command again with fresh lookups when nothing was committed.
      if (!started && i < (refresh ? tries() : 2) && noLongerValid(e)) {
        await pause(BACKOFF[i], name);
        if (refresh) await settled(refresh);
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
      if (i >= tries() || !noLongerValid(e)) throw e;
      await pause(BACKOFF[i]);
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

/** What an edit returns for each clip: its id, name and timing (5 Premiere requests a clip, against 11 for
 * clipInfo). get_sequence has the rest. Every request a command makes is load on Premiere's scripting layer, which
 * crashed Premiere 27 under heavy scripting (twice, seen live). */
async function clipBrief(c: ClipAt): Promise<Record<string, unknown>> {
  const it = c.item;
  return { id: c.id, name: await it.getName(), start: c.start, end: c.end, in: secs(await it.getInPoint()), out: secs(await it.getOutPoint()) };
}

/** Tracks top to bottom as Premiere shows them (Vn..V1, then A1..An), each with its clips (brief: clipBrief). */
async function listTracks(seq: Sequence, only?: TrackRef[], from?: number, to?: number, brief = false): Promise<Record<string, unknown>[]> {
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
    o.clips = await inOrder(clips, brief ? clipBrief : clipInfo);
    if (t.kind === "V") {
      // Transitions come back as null items (seen live, 26.5): only their number is known.
      const n = track.getTrackItems(C.TrackItemType.TRANSITION, false).length;
      if (n) o.transitions = n;
    }
    out.push(o);
  }
  return out;
}

/** The clips' spans on tracks before an edit (2 reads a clip): changed() then lists only what the edit changed. */
type Snapshot = Map<string, Array<[number, number]>>;

async function snapshot(seq: Sequence, refs: TrackRef[]): Promise<Snapshot> {
  const out: Snapshot = new Map();
  for (const t of refs) {
    if (t.index >= (await trackCount(seq, t.kind))) continue;
    out.set(trackName(t), (await trackClips(await getTrack(seq, t), t)).map((c) => [c.start, c.end] as [number, number]));
  }
  return out;
}

/**
 * The tracks an edit touched, as they are now: what the model needs for the new clip ids. With a snapshot from
 * before the edit, only what changed: the clips whose span is new (placed, trimmed, moved) or that are in `touched`,
 * `moved` when other clips' ids shifted (positions), and `count`. Whole tracks cost 2-3.5k characters a result in real
 * use (ae-motion's edits return ~50). Without a snapshot, every clip (brief).
 */
async function changed(seq: Sequence, refs: TrackRef[], extra: Record<string, unknown> = {}, before?: Snapshot, touched: string[] = []): Promise<Record<string, unknown>> {
  const uniq = refs.filter((t, i) => refs.findIndex((u) => u.kind === t.kind && u.index === t.index) === i);
  if (!before) return { ...extra, tracks: await settled(() => listTracks(seq, uniq, undefined, undefined, true)) };
  const want = new Set(touched.map((id) => id.toUpperCase()));
  const tracks = await settled(async () => {
    const out: Record<string, unknown>[] = [];
    for (const t of uniq) {
      if (t.index >= (await trackCount(seq, t.kind))) continue;
      const name = trackName(t);
      const now = await trackClips(await getTrack(seq, t), t);
      const was = (before.get(name) ?? []).map((s, i) => ({ s, i, used: false }));
      const same = (a: number, b: number) => Math.abs(a - b) < 1e-3;
      const shifted: Array<[number, number]> = []; // [old index, new index], 0-based
      const listed: ClipAt[] = [];
      now.forEach((c, i) => {
        const hit = was.find((w) => !w.used && same(w.s[0], c.start) && same(w.s[1], c.end));
        if (hit) {
          hit.used = true;
          if (hit.i !== i) shifted.push([hit.i, i]);
        }
        if (!hit || want.has(c.id.toUpperCase())) listed.push(c);
      });
      const o: Record<string, unknown> = { id: name, clips: await inOrder(listed, clipBrief) };
      // runs of clips that moved by the same number of places: "V1.3-V1.8 -> V1.4-V1.9"
      const moved: string[] = [];
      for (let k = 0; k < shifted.length; ) {
        let j = k;
        while (j + 1 < shifted.length && shifted[j + 1][1] === shifted[j][1] + 1 && shifted[j + 1][1] - shifted[j + 1][0] === shifted[k][1] - shifted[k][0]) j++;
        const ids = (n: number, m: number) => (n === m ? `${name}.${n + 1}` : `${name}.${n + 1}-${name}.${m + 1}`);
        moved.push(`${ids(shifted[k][0], shifted[j][0])} -> ${ids(shifted[k][1], shifted[j][1])}`);
        k = j + 1;
      }
      if (moved.length) o.moved = moved;
      o.count = now.length;
      if (t.kind === "V") {
        const n = (await getTrack(seq, t)).getTrackItems(C.TrackItemType.TRANSITION, false).length;
        if (n) o.transitions = n;
      }
      out.push(o);
    }
    return out;
  });
  return { ...extra, tracks };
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
