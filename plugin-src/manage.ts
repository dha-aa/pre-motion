// Projects and sequences as wholes, selection, scene detection, encoding and interchange, Source Monitor,
// properties, app settings and events.

commands.new_project = async (a) => {
  const p = await ppro.Project.createProject(a.path);
  if (!p) fail("PR_ERROR", `Premiere did not create ${a.path}.`, "Check the folder exists and is writable.");
  return { name: p.name, path: p.path };
};

commands.close_project = async (a) => {
  const p = await activeProject();
  const name = p.name;
  if (a.save && !(await p.save())) fail("PR_ERROR", "Premiere did not save the project, so it was not closed.");
  const o = new ppro.CloseProjectOptions();
  o.setPromptIfDirty(false);
  o.setShowCancelButton(false);
  if (!(await p.close(o))) fail("PR_ERROR", `Premiere did not close ${name}.`);
  return { closed: name, saved: !!a.save };
};

commands.import_from = async (a) => {
  const p = await activeProject();
  const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
  const root = await p.getRootItem();
  const beforeItems = new Set((await root.getItems()).map((i) => i.getId()));
  let ok: boolean;
  // Premiere rejects an explicit undefined (seen live): optional arguments are left out, not passed empty.
  if (a.kind === "sequences") {
    ok = a.names ? await p.importSequences(a.path, a.names.map((n: string) => ppro.Guid.fromString(n))) : await p.importSequences(a.path);
  } else {
    const bin = a.bin_id ? ppro.ProjectItem.cast(await findBin(p, a.bin_id)) : null;
    if (a.names) ok = bin ? await p.importAEComps(a.path, a.names, bin) : await p.importAEComps(a.path, a.names);
    else ok = bin ? await p.importAllAEComps(a.path, bin) : await p.importAllAEComps(a.path);
  }
  if (!ok) fail("PR_ERROR", `Premiere did not import from ${a.path}.`, a.kind === "ae_comps" ? "After Effects must be installed (app_settings shows it)." : "Check the sequence ids (get_project in that project).");
  const sequences = (await p.getSequences()).filter((s) => !before.has(s.guid.toString())).map((s) => ({ id: s.guid.toString(), name: s.name }));
  const items = await inOrder((await root.getItems()).filter((i) => !beforeItems.has(i.getId())), async (i) => itemInfo(i, await kindOf(i)));
  return { sequences, items };
};

async function newSequenceSince(p: Project, before: Set<string>): Promise<Sequence> {
  const s = (await p.getSequences()).find((x) => !before.has(x.guid.toString()));
  if (!s) fail("PR_ERROR", "Premiere did not make the sequence.");
  return s;
}

async function renameSequence(p: Project, seq: Sequence, name: string | undefined): Promise<void> {
  if (!name) return;
  const item = await seq.getProjectItem();
  await commit(p, "rename sequence", () => [item.createSetNameAction(name)]);
}

commands.duplicate_sequence = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
  await commit(p, "duplicate sequence", () => [seq.createCloneAction()]);
  const copy = await newSequenceSince(p, before);
  await renameSequence(p, copy, a.name);
  return sequenceSummary(await findSequence(p, copy.guid.toString()));
};

commands.subsequence = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const was = [await seq.getInPoint(), await seq.getOutPoint()];
  await commit(p, "subsequence range", () => [seq.createSetInPointAction(tickAt(a.from, rate)), seq.createSetOutPointAction(tickAt(a.to, rate))]);
  const fresh = await findSequence(p, seq.guid.toString());
  const made = await fresh.createSubsequence(a.all_tracks !== false);
  // The range was only for this: the sequence gets its own in/out back (createSubsequence uses them, seen live).
  let back = await settled(() => findSequence(p, seq.guid.toString()));
  await commit(p, "restore in/out", () => [back.createSetInPointAction(was[0]), back.createSetOutPointAction(was[1])], async () => {
    back = await findSequence(p, seq.guid.toString());
  });
  if (!made) fail("PR_ERROR", "Premiere did not make the subsequence.");
  await renameSequence(p, made, a.name);
  return sequenceSummary(await findSequence(p, made.guid.toString()));
};

/** The id ("V1.2") of a track item, found by its track and start. */
async function idOf(seq: Sequence, item: Clip): Promise<string | null> {
  // Adobe's declarations type the class as a plain object; at runtime it is the constructor (as Adobe's sample uses it).
  const kind: "V" | "A" = item instanceof (ppro.VideoClipTrackItem as unknown as new () => object) ? "V" : "A";
  const t: TrackRef = { kind, index: await item.getTrackIndex() };
  const start = secs(await item.getStartTime());
  const c = (await trackClips(await getTrack(seq, t), t)).find((x) => Math.abs(x.start - start) < 0.001);
  return c ? c.id : null;
}

/** Selects exactly these clips in the timeline (the selection object only lives inside its callback). */
function selectClips(seq: Sequence, clips: ClipAt[]): void {
  let ok = false;
  ppro.TrackItemSelection.createEmptySelection((sel) => {
    for (const c of clips) sel.addItem(c.item, true);
    ok = seq.setSelection(sel);
  });
  if (!ok) fail("PR_ERROR", "Premiere did not change the selection.");
}

commands.selection = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  if (a.clear) await seq.clearSelection();
  if (a.select) selectClips(seq, await findClips(seq, a.select));
  const items = await (await seq.getSelection()).getTrackItems();
  const clips = (await inOrder(items, (i) => idOf(seq, i))).filter(Boolean);
  const panel = await maybe(async () => (await ppro.ProjectUtils.getSelection(p)).getItems());
  return { clips, project_items: (panel ?? []).map((i) => ({ id: i.getId(), name: i.name })) };
};

const SCENE_OPS: Record<string, string> = { cut: "APPLYCUT", markers: "CREATEMARKER", subclips: "CREATESUBCLIP" };

commands.detect_scenes = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  selectClips(seq, await findClips(seq, a.clips));
  const sel = await seq.getSelection();
  const op = constant("SequenceOperation", SCENE_OPS[a.action ?? "cut"]) as unknown as string;
  if (!(await ppro.SequenceUtils.performSceneEditDetectionOnSelection(op, sel))) fail("PR_ERROR", "Premiere did not run scene edit detection.", "It needs video clips; another analysis may be running.");
  return { started: a.action ?? "cut", clips: a.clips, note: "Detection runs in the background: read get_sequence (cuts, markers) or get_project (subclips) when it is done." };
};

commands.encode = async (a) => {
  const enc = ppro.EncoderManager.getManager();
  if (!enc.isAMEInstalled) fail("UNSUPPORTED", "Adobe Media Encoder is not installed.");
  let ok: boolean;
  if (a.item_id) {
    const p = await activeProject();
    const { clip } = await clipItem(p, a.item_id);
    ok = await enc.encodeProjectItem(clip, a.output, a.preset, 0, false, a.start !== false);
  } else {
    const out = a.out !== undefined ? tickAt(a.out) : ppro.TickTime.TIME_MAX;
    ok = await enc.encodeFile(a.path, a.output, a.preset, tickAt(a.in ?? 0), out, 0, false, a.start !== false);
  }
  if (!ok) fail("PR_ERROR", "Media Encoder did not take the job.", "Check the preset (find_presets kind export) and that the output folder exists.");
  return { queued: a.output, started: a.start !== false };
};

commands.export_timeline = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const X = ppro.ProjectConverter;
  if (!X) fail("UNSUPPORTED", "Timeline export needs Premiere 26.3 or later.");
  let ok: boolean;
  if (a.format === "aaf") {
    const o = new ppro.AAFExportOptions();
    const x = a.aaf ?? {};
    if (x.embed_audio !== undefined) o.setEmbedAudio(x.embed_audio);
    if (x.mixdown_video !== undefined) o.setMixdownVideo(x.mixdown_video);
    if (x.handle_frames !== undefined) o.setHandleFrames(x.handle_frames);
    if (x.trim_sources !== undefined) o.setTrimSources(x.trim_sources);
    if (x.sample_rate !== undefined) o.setSampleRate(x.sample_rate);
    if (x.bits_per_sample !== undefined) o.setBitsPerSample(x.bits_per_sample);
    if (x.audio_format !== undefined) o.setAudioFileFormat(constant("AAFExportAudioFormat", x.audio_format === "aiff" ? "AIFF" : "WAV"));
    if (x.render_audio_effects !== undefined) o.setRenderAudioEffects(x.render_audio_effects);
    if (x.mono !== undefined) o.setExplodeToMono(x.mono);
    ok = await X.exportAAF(seq, a.output, o);
  } else if (a.format === "fcpxml") ok = await X.exportAsFinalCutProXML(seq, a.output, true);
  else ok = await X.exportAsOpenTimelineIO(seq, a.output, true);
  if (!ok) fail("PR_ERROR", `Premiere did not export ${a.format}.`, "Check the output folder exists.");
  return { output: a.output, format: a.format, sequence: seq.name };
};

/** Polls a read until it gives what is wanted: the Source Monitor opens and seeks after its calls return (seen live). */
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) {
    await pause(100, "the Source Monitor");
    v = await read();
  }
  return v;
}

commands.source_monitor = async (a) => {
  const S = ppro.SourceMonitor;
  if (a.close === "all") await S.closeAllClips();
  else if (a.close === "current") await S.closeClip();
  const current = () => maybe(() => S.getProjectItem());
  if (a.open_item) {
    const p = await activeProject();
    if (!(await S.openProjectItem((await findItem(p, a.open_item)).item))) fail("PR_ERROR", "Premiere did not open the item in the Source Monitor.");
    await until(current, (i) => !!i && i.getId() === a.open_item);
  }
  if (a.open_path) {
    if (!(await S.openFilePath(a.open_path))) fail("PR_ERROR", `Premiere did not open ${a.open_path}.`);
    await until(current, (i) => !!i);
  }
  const position = () => maybe(async () => secs(await S.getPosition()));
  if (a.position !== undefined) {
    if (typeof S.setPosition !== "function") fail("UNSUPPORTED", "Moving the Source Monitor needs Premiere 26.3 or later.");
    await S.setPosition(tickAt(a.position));
    await until(position, (v) => v !== undefined && Math.abs(v - a.position) < 0.05);
  }
  if (a.play !== undefined) await S.play(a.play);
  const item = await current();
  const pos = await position();
  // Nothing open reads as -400000 s.
  return { item: item ? { id: item.getId(), name: item.name } : null, ...(pos !== undefined && pos >= 0 ? { position: pos } : {}) };
};

commands.properties = async (a) => {
  const p = await activeProject();
  const owner = async () => (a.owner === "sequence" ? findSequence(p, a.sequence_id) : p);
  const props = async () => ppro.Properties.getProperties(await owner());
  const flag = constant("PropertyType", a.persistent === false ? "NON_PERSISTENT" : "PERSISTENT");
  if (a.set || a.clear) {
    const pr = await props();
    await commit(p, "properties", () => [
      ...Object.entries(a.set ?? {}).map(([k, v]) => pr.createSetValueAction(k, v as string | number | boolean, flag)),
      ...(a.clear ?? []).map((k: string) => pr.createClearValueAction(k)),
    ]);
  }
  const names: string[] = [...(a.get ?? []), ...Object.keys(a.set ?? {}), ...(a.clear ?? [])];
  const pr = await props();
  const values: Record<string, string | null> = {};
  for (const n of names) values[n] = pr.hasValue(n) ? pr.getValue(n) : null;
  return { owner: a.owner ?? "project", values };
};

const PREFS: Record<string, string> = { auto_peak_generation: "AUTO_PEAK_GENERATION", import_workspace: "IMPORT_WORKSPACE", show_quickstart_dialog: "SHOW_QUICKSTART_DIALOG" };
const SCRATCH: Record<string, string> = { capture: "CAPTURE", audio_preview: "AUDIO_PREVIEW", video_preview: "VIDEO_PREVIEW", auto_save: "AUTO_SAVE", ccl_libraries: "CCL_LIBRARIES", capsule_media: "CAPSULE_MEDIA" };

commands.app_settings = async (a) => {
  const persistent = constant("PropertyType", "PERSISTENT");
  for (const [k, v] of Object.entries(a.preferences ?? {})) {
    if (!ppro.AppPreference.setValue(constant("PreferenceKey", PREFS[k]), v as boolean, persistent)) fail("PR_ERROR", `Premiere did not set the preference ${k}.`);
  }
  const p = await activeProject();
  const PS = ppro.ProjectSettings;
  if (a.scratch_disks) {
    const sd = await PS.getScratchDiskSettings(p);
    for (const [k, v] of Object.entries(a.scratch_disks)) sd.setScratchDiskPath(constant("ScratchDiskFolderType", SCRATCH[k]), constant("ScratchDiskFolder", String(v).toUpperCase()));
    await commit(p, "scratch disks", () => [PS.createSetScratchDiskSettingsAction(p, sd)]);
  }
  if (a.pause_growing !== undefined && !(await p.pauseGrowing(a.pause_growing))) fail("PR_ERROR", "Premiere did not change growing-media refresh.");
  if (a.ingest !== undefined) {
    const read = async () => {
      const s = await PS.getIngestSettings(p);
      await s.setIngestEnabled(a.ingest);
      return s;
    };
    let ing = await read();
    await commit(p, "ingest", () => [PS.createSetIngestSettingsAction(p, ing)], async () => {
      ing = await read();
    });
  }
  const preferences: Record<string, string> = {};
  for (const [k, key] of Object.entries(PREFS)) preferences[k] = ppro.AppPreference.getValue(constant("PreferenceKey", key));
  const sd = await maybe(() => PS.getScratchDiskSettings(p));
  const scratch_disks: Record<string, string> = {};
  if (sd) for (const [k, key] of Object.entries(SCRATCH)) scratch_disks[k] = sd.getScratchDiskPath(constant("ScratchDiskFolderType", key));
  const ingest = await maybe(async () => (await PS.getIngestSettings(p)).getIsIngestEnabled());
  const white = await maybe(async () => (await p.getColorSettings()).getGraphicsWhiteLuminance());
  return {
    preferences,
    scratch_disks,
    ingest,
    graphics_white_nits: white,
    after_effects: await maybe(() => ppro.Utils.isAEInstalled()),
    media_encoder: ppro.EncoderManager.getManager().isAMEInstalled,
    premiere: uxp.host.version,
  };
};

// ---------------------------------------------------------------- events

/** Which events each category listens to: [constants group, key]. Render events belong to the encoder. */
const EVENT_SETS: Record<string, Array<[string, string]>> = {
  project: [["ProjectEvent", "OPENED"], ["ProjectEvent", "CLOSED"], ["ProjectEvent", "DIRTY"], ["ProjectEvent", "ACTIVATED"]],
  selection: [["ProjectEvent", "PROJECT_ITEM_SELECTION_CHANGED"], ["SequenceEvent", "SELECTION_CHANGED"]],
  sequence: [["SequenceEvent", "ACTIVATED"], ["SequenceEvent", "CLOSED"]],
  render: [["EncoderEvent", "RENDER_QUEUE"], ["EncoderEvent", "RENDER_PROGRESS"], ["EncoderEvent", "RENDER_COMPLETE"], ["EncoderEvent", "RENDER_ERROR"], ["EncoderEvent", "RENDER_CANCEL"]],
  import: [["OperationCompleteEvent", "IMPORT_MEDIA_COMPLETE"]],
  export: [["OperationCompleteEvent", "EXPORT_MEDIA_COMPLETE"]],
};

/** An event's plain fields (names, paths, ids, progress), without Premiere objects. */
function eventFields(e: unknown): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  if (!e || typeof e !== "object") return o;
  for (const k in e as Record<string, unknown>) {
    const v = (e as Record<string, unknown>)[k];
    if (["string", "number", "boolean"].includes(typeof v)) o[k] = v;
  }
  return o;
}

interface Watch {
  seen: Array<Record<string, unknown>>;
  off: Array<() => void>;
  t0: number;
}

/** Watches started with action start, collecting until read. The plugin runs one command at a time, so a
 * blocking listen would hold back the very commands (an export, an encode) whose events it waits for. */
const watches = new Map<string, Watch>();
let nextWatch = 1;

function subscribe(categories: string[]): Watch {
  const w: Watch = { seen: [], off: [], t0: Date.now() };
  const enc = ppro.EncoderManager.getManager();
  for (const cat of categories) {
    for (const [group, key] of EVENT_SETS[cat]) {
      const table = (C as unknown as Record<string, Record<string, unknown>>)[group];
      if (!table || !(key in table)) continue;
      const name = table[key] as string;
      const handler = (e?: object) => {
        if (w.seen.length < 2000) w.seen.push({ t: round((Date.now() - w.t0) / 1000, 100), event: lower(`${group.replace(/Event$/, "")}.${key}`), ...eventFields(e) });
      };
      if (group === "EncoderEvent") {
        ppro.EventManager.addEventListener(enc, name, handler);
        w.off.push(() => ppro.EventManager.removeEventListener(enc, name, handler));
      } else {
        ppro.EventManager.addGlobalEventListener(name, handler);
        w.off.push(() => ppro.EventManager.removeGlobalEventListener(name, handler));
      }
    }
  }
  return w;
}

function unsubscribe(w: Watch): void {
  for (const f of w.off) {
    try {
      f();
    } catch {
      // already gone
    }
  }
}

const eventsOf = (w: Watch) => ({ seconds: round((Date.now() - w.t0) / 1000, 10), events: w.seen.slice(0, 500), ...(w.seen.length > 500 ? { more: w.seen.length - 500 } : {}) });

commands.watch_events = async (a) => {
  const action = a.action ?? "listen";
  if (action === "start") {
    const id = "w" + nextWatch++;
    watches.set(id, subscribe(a.events));
    return { watch_id: id, note: "Collecting. Run other tools, then watch_events action read with this watch_id." };
  }
  if (action === "read") {
    const w = watches.get(a.watch_id);
    if (!w) fail("NOT_FOUND", `No watch ${a.watch_id}.`, "Start one with action start; a plugin reload ends running watches.");
    if (a.stop !== false) {
      unsubscribe(w);
      watches.delete(a.watch_id);
    }
    return { watch_id: a.watch_id, ...eventsOf(w) };
  }
  const w = subscribe(a.events);
  await new Promise((r) => setTimeout(r, (a.seconds ?? 15) * 1000));
  unsubscribe(w);
  return eventsOf(w);
};

