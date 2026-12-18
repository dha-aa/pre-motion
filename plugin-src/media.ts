// Source media: project item details and changes, transcripts, metadata.

/** Reads that a given Premiere may not support or that fail on some media: left out instead of failing. */
async function maybe<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

const LABEL_NAMES = () => Object.keys(C.ProjectItemColorLabel as unknown as Record<string, number>);

commands.get_item = async (a) => {
  const p = await activeProject();
  const f = await findItem(p, a.item_id);
  const o = await itemInfo(f.item, f.kind);
  o.bin = f.parent.name;
  const label = await maybe(() => f.item.getColorLabelIndex());
  if (label !== undefined) {
    const table = C.ProjectItemColorLabel as unknown as Record<string, number>;
    o.label = lower(LABEL_NAMES().find((k) => table[k] === label) ?? String(label));
  }
  if (f.kind === "bin") {
    o.item_count = (await ppro.FolderItem.cast(f.item).getItems()).length;
    return o;
  }
  const c = ppro.ClipProjectItem.cast(f.item);
  const [inP, outP] = [await maybe(() => c.getInPoint(C.MediaType.VIDEO)), await maybe(() => c.getOutPoint(C.MediaType.VIDEO))];
  // Unset in/out read as -400000 s (seen live): shown only when really set.
  if (inP && outP && secs(inP) >= 0 && secs(outP) >= 0 && (secs(inP) > 0 || (o.duration !== undefined && Math.abs(secs(outP) - (o.duration as number)) > 0.01))) o.in_out = [secs(inP), secs(outP)];
  if (await maybe(() => c.hasProxy())) o.proxy = await maybe(() => c.getProxyPath());
  if (await maybe(() => c.isMulticamClip())) o.multicam = true;
  if (await maybe(() => c.isMergedClip())) o.merged = true;
  // No LUT reads as the all-zero GUID.
  const realLut = (id: string | undefined) => (id && !/^[0-]+$/.test(id) ? id : undefined);
  const lut = realLut(await maybe(() => c.getInputLUTID()));
  if (lut) o.input_lut = lut;
  const embedded = realLut(await maybe(() => c.getEmbeddedLUTID()));
  if (embedded) o.embedded_lut = embedded;
  const origin = await maybe(() => c.getOriginatingProjectPath());
  if (origin && origin !== p.path) o.from_project = origin;
  const fi = await maybe(() => c.getFootageInterpretation());
  if (fi) {
    // The ALPHACHANNEL_ / FIELD_TYPE_ constants are not there at runtime (seen live, 26.5): Premiere's own codes.
    const interp: Record<string, unknown> = { fps: round(fi.getFrameRate(), 1000), pixel_aspect: round(fi.getPixelAspectRatio(), 10000), alpha_usage: fi.getAlphaUsage(), field_type: fi.getFieldType() };
    if (fi.getIgnoreAlpha()) interp.ignore_alpha = true;
    if (fi.getInvertAlpha()) interp.invert_alpha = true;
    if (fi.getRemovePullDown()) interp.remove_pulldown = true;
    const vr = await maybe(() => ({ layout: fi.getVrLayout(), conform: fi.getVrConform(), horizontal_view: fi.getVrHorzView(), vertical_view: fi.getVrVertView() }));
    if (vr && vr.layout) interp.vr = vr;
    o.interpretation = interp;
  }
  if (ppro.Transcript && (await maybe(() => ppro.Transcript.hasTranscript(c)))) o.transcript = true;
  const markers = await maybe(async () => (await ppro.Markers.getMarkers(c)).getMarkers().length);
  if (markers) o.markers = markers;
  if (a.metadata) {
    const cut = (s: string | undefined) => (s && s.length > 6000 ? s.slice(0, 6000) + "...(cut)" : s);
    o.xmp = cut(await maybe(() => ppro.Metadata.getXMPMetadata(f.item)));
    o.project_metadata = cut(await maybe(() => ppro.Metadata.getProjectMetadata(f.item)));
  }
  return o;
};

commands.edit_media = async (a) => {
  const p = await activeProject();
  const first = await clipItem(p, a.item_id);
  if (first.found.kind === "sequence") fail("BAD_ARGS", `Item ${a.item_id} is a sequence.`, "edit_media changes source media; set_sequence changes sequences.");
  // Each step looks the item up again: a change leaves the object it was made on invalid (seen live).
  const clip = async () => (await clipItem(p, a.item_id)).clip;
  const done: string[] = [];
  if (a.relink) {
    const c = await clip();
    if (!(await c.canChangeMediaPath())) fail("UNSUPPORTED", "Premiere can't relink this item.");
    if (!(await c.changeMediaFilePath(a.relink, false))) fail("PR_ERROR", `Premiere did not relink to ${a.relink}.`, "Check the file has the same kind of media (video / audio / still).");
    done.push("relinked");
  }
  if (a.proxy) {
    const c = await clip();
    if (!(await c.canProxy())) fail("UNSUPPORTED", "This item can't take a proxy.");
    if (!(await c.attachProxy(a.proxy, false, false))) fail("PR_ERROR", `Premiere did not attach ${a.proxy} as a proxy.`, "A proxy must match the original's duration and aspect.");
    done.push("proxy attached");
  }
  if (a.refresh) {
    await (await clip()).refreshMedia();
    done.push("refreshed");
  }
  const interp = a.ignore_alpha !== undefined || a.alpha_usage !== undefined || a.invert_alpha !== undefined || a.field_type !== undefined || a.remove_pulldown !== undefined || a.vr !== undefined;
  if (interp) {
    const fi = await (await clip()).getFootageInterpretation();
    if (a.ignore_alpha !== undefined) fi.setIgnoreAlpha(a.ignore_alpha);
    if (a.alpha_usage !== undefined) fi.setAlphaUsage(a.alpha_usage);
    if (a.invert_alpha !== undefined) fi.setInvertAlpha(a.invert_alpha);
    if (a.field_type !== undefined) fi.setFieldType(a.field_type);
    if (a.remove_pulldown !== undefined) fi.setRemovePullDown(a.remove_pulldown);
    if (a.vr?.layout !== undefined) fi.setVrLayout(a.vr.layout);
    if (a.vr?.conform !== undefined) fi.setVrConform(a.vr.conform);
    if (a.vr?.horizontal_view !== undefined) fi.setVrHorzView(a.vr.horizontal_view);
    if (a.vr?.vertical_view !== undefined) fi.setVrVertView(a.vr.vertical_view);
    let c = await clip();
    await commit(p, "interpret footage", () => [c.createSetFootageInterpretationAction(fi)], async () => {
      c = await clip();
    });
    done.push("interpreted");
  }
  const simple: Array<[string, (c: ClipProjectItem) => Action]> = [];
  if (a.fps !== undefined) simple.push(["frame rate", (c) => c.createSetOverrideFrameRateAction(a.fps)]);
  if (a.pixel_aspect) simple.push(["pixel aspect", (c) => c.createSetOverridePixelAspectRatioAction(a.pixel_aspect[0], a.pixel_aspect[1])]);
  if (a.scale_to_frame) simple.push(["scale to frame", (c) => c.createSetScaleToFrameSizeAction()]);
  if (a.input_lut !== undefined) simple.push(["input LUT", (c) => c.createSetInputLUTIDAction(a.input_lut)]);
  if (a.clear_in_out) simple.push(["in/out cleared", (c) => c.createClearInOutPointsAction()]);
  else if (a.in !== undefined && a.out !== undefined) simple.push(["in/out", (c) => c.createSetInOutPointsAction(tickAt(a.in), tickAt(a.out))]);
  else if (a.in !== undefined) simple.push(["in", (c) => c.createSetInPointAction(tickAt(a.in))]);
  else if (a.out !== undefined) simple.push(["out", (c) => c.createSetOutPointAction(tickAt(a.out))]);
  if (a.offline) simple.push(["offline", (c) => c.createSetOfflineAction()]);
  for (const [what, make] of simple) {
    let c = await clip();
    await commit(p, what, () => [make(c)], async () => {
      c = await clip();
    });
    done.push(what);
  }
  let subclip: Record<string, unknown> | undefined;
  if (a.subclip) {
    const s = a.subclip;
    const parent = (await findItem(p, a.item_id)).parent;
    const before = new Set((await parent.getItems()).map((i) => i.getId()));
    let c = await clip();
    if (typeof c.createSubClipAction !== "function") fail("UNSUPPORTED", "Subclips need Premiere 26.3 or later.");
    await commit(p, "subclip", () => [c.createSubClipAction(s.name, tickAt(s.start), tickAt(s.end), !!s.hard_boundaries, { takeVideo: s.video !== false, takeAudio: s.audio !== false })], async () => {
      c = await clip();
    });
    const made = (await parent.getItems()).find((i) => !before.has(i.getId()));
    if (!made) fail("PR_ERROR", "Premiere did not make the subclip.");
    subclip = await itemInfo(made, "clip");
    // A subclip's media is the whole file; its length is its in..out (seen live).
    const sc = ppro.ClipProjectItem.cast(made);
    const range = await maybe(async () => secs(await sc.getOutPoint(C.MediaType.VIDEO)) - secs(await sc.getInPoint(C.MediaType.VIDEO)));
    if (range !== undefined && range > 0) subclip.duration = round(range);
    done.push("subclip");
  }
  const item = await commands.get_item({ item_id: a.item_id });
  return subclip ? { done, item, subclip } : { done, item };
};

// ---------------------------------------------------------------- transcripts

interface Word {
  text: string;
  start: number;
  end: number;
  timeline?: [number, number];
  eos?: boolean;
}

commands.transcribe = async (a) => {
  const T = ppro.Transcript;
  if (!T) fail("UNSUPPORTED", "This Premiere has no transcript API.");
  if (a.action === "languages") {
    return { languages: T.querySupportedLanguages().map((l) => ({ code: l.languageCode, name: l.displayString, installed: T.isLanguagePackAvailable(l.languageCode) })) };
  }
  const p = await activeProject();
  const item = async () => (await clipItem(p, a.item_id)).clip;
  if (a.action === "import") {
    const c = await item();
    const segs = T.importFromJSON(a.json);
    await commit(p, "import transcript", () => [T.createImportTextSegmentsAction(segs, c)]);
    // Premiere 26.5.2 accepts the import, then has no transcript at all, even one it had (seen live, both import
    // routes): say so instead of reporting success.
    if (!T.hasTranscript(await item())) {
      fail("PR_ERROR", "Premiere accepted the transcript but kept none (a known 26.5 problem); the item now has no transcript.", "Run transcribe with action transcribe to get Premiere's own transcript back.");
    }
    return { imported: true };
  }
  if (a.action === "transcribe" && (a.force || !T.hasTranscript(await item()))) {
    if (a.language && !T.isLanguagePackAvailable(a.language)) fail("NOT_FOUND", `The ${a.language} language pack is not installed.`, "transcribe action languages lists them; install packs in Premiere's Text panel.");
    // Premiere rejects an explicit undefined: pass options only when there are some.
    const ok = a.language ? await T.transcribeClipProjectItem(await item(), { languageCode: a.language }) : await T.transcribeClipProjectItem(await item());
    if (!ok) fail("PR_ERROR", "Premiere did not transcribe the item.", "Check it has audio with speech, and the language.");
  }
  const c = await item();
  if (!T.hasTranscript(c)) fail("NOT_FOUND", `Item ${a.item_id} has no transcript.`, "Run transcribe with action transcribe first.");
  const json = await T.exportToJSON(c);
  if (a.raw) return { json };
  const data = JSON.parse(json) as { language?: string; segments?: Array<{ start: number; duration: number; words?: Array<{ text: string; start: number; duration: number; eos?: boolean }> }> };
  let map: ((t: number) => number) | null = null;
  if (a.clip) {
    const seq = await findSequence(p, a.sequence_id);
    const tc = await findClip(seq, a.clip);
    const k = await timingOf(tc);
    map = (t) => round(k.start + (t - k.in));
  }
  const words: Word[] = [];
  for (const s of data.segments ?? []) {
    for (const w of s.words ?? []) {
      const x: Word = { text: w.text, start: round(w.start), end: round(w.start + w.duration) };
      if (map) x.timeline = [map(w.start), map(w.start + w.duration)];
      if (w.eos) x.eos = true;
      words.push(x);
    }
  }
  return { language: data.language, words, text: words.map((w) => w.text).join(" ") };
};

// ---------------------------------------------------------------- metadata

const META_TYPES: Record<string, string> = { text: "TEXT", integer: "INTEGER", real: "REAL", boolean: "BOOLEAN" };

commands.metadata = async (a) => {
  const M = ppro.Metadata;
  if (a.action === "purge_cache") {
    if (!ppro.MediaManager) fail("UNSUPPORTED", "Purging the media cache needs Premiere 26.5 or later.");
    return { purged: await ppro.MediaManager.purgeMediaCache() };
  }
  if (a.action === "c2pa") {
    if (!ppro.C2PAService) fail("UNSUPPORTED", "Content credentials need Premiere 26.5 or later.");
    const r = ppro.C2PAService.getManifest(a.path, !!a.validate);
    const L = C.C2PAManifestLocation as unknown as Record<string, unknown>;
    const where = Object.keys(L).find((k) => L[k] === r.manifestLocation);
    let manifest: unknown = r.manifest;
    try {
      manifest = JSON.parse(r.manifest);
    } catch {
      // not JSON: keep the text
    }
    return { location: where ? lower(where) : r.manifestLocation, manifest };
  }
  if (a.action === "add_field") {
    const ok = await M.addPropertyToProjectMetadataSchema(a.name, a.label ?? a.name, constant("MetadataType", META_TYPES[a.type ?? "text"]));
    if (!ok) fail("PR_ERROR", `Premiere did not add the field ${a.name}.`, "It may exist already.");
    return { added: a.name };
  }
  const p = await activeProject();
  const item = async () => (await findItem(p, a.item_id)).item;
  if (a.action === "get_xmp") return { xmp: await M.getXMPMetadata(await item()) };
  if (a.action === "get_project") return { metadata: await M.getProjectMetadata(await item()) };
  if (a.action === "columns") return { columns: await M.getProjectColumnsMetadata(await item()) };
  if (a.action === "set_xmp") {
    const it = await item();
    await commit(p, "set XMP", () => [M.createSetXMPMetadataAction(it, a.value)]);
    return { xmp: await M.getXMPMetadata(await item()) };
  }
  const it = await item();
  await commit(p, "set project metadata", () => [M.createSetProjectMetadataAction(it, a.value, a.fields ?? [])]);
  return { metadata: await M.getProjectMetadata(await item()) };
};
