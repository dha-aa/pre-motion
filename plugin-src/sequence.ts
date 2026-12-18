// Sequences, tracks and markers.

async function sequenceSummary(seq: Sequence): Promise<Record<string, unknown>> {
  const st = await seq.getSettings();
  const rect = await st.getVideoFrameRect();
  return {
    id: seq.guid.toString(),
    name: seq.name,
    width: rect.width,
    height: rect.height,
    fps: round(st.getVideoFrameRate().value, 1000),
    duration: secs(await seq.getEndTime()),
  };
}

const FIELDS: Record<string, string> = { progressive: "PROGRESSIVE", upper_first: "UPPER_FIRST", lower_first: "LOWER_FIRST" };
const SETTING_KEYS = ["width", "height", "fps", "audio_sample_rate", "pixel_aspect", "field", "max_bit_depth", "max_render_quality", "linear_color", "editing_mode", "preview_codec", "preview_format", "timecode", "audio_time", "preview_size"];
const TIMECODES: Record<string, string> = { "23.976": "FPS_23_976", "25": "FPS_25", "29.97": "FPS_29_97", "29.97_ndf": "FPS_29_97_NON_DROP", frames: "FRAMES", "16mm": "FEET_FRAME_16mm", "35mm": "FEET_FRAME_35mm" };
const AUDIO_TIMES: Record<string, string> = { samples: "SAMPLE_RATE", milliseconds: "MILLISECONDS" };

/** Every sequence setting goes through a settings object applied with one action. */
async function applySize(p: Project, seq: Sequence, a: Args): Promise<void> {
  if (!SETTING_KEYS.some((k) => a[k] !== undefined)) return;
  const st = await seq.getSettings();
  if (a.audio_sample_rate !== undefined) await st.setAudioSampleRate(ppro.FrameRate.createWithValue(a.audio_sample_rate));
  if (a.pixel_aspect !== undefined) await st.setVideoPixelAspectRatio(a.pixel_aspect);
  if (a.field !== undefined) await st.setVideoFieldType(constant("VideoFieldType", FIELDS[a.field]));
  if (a.max_bit_depth !== undefined) await st.setMaximumBitDepth(a.max_bit_depth);
  if (a.max_render_quality !== undefined) await st.setMaxRenderQuality(a.max_render_quality);
  if (a.linear_color !== undefined) await st.setCompositeInLinearColor(a.linear_color);
  if (a.editing_mode !== undefined) await st.setEditingMode(a.editing_mode);
  if (a.preview_codec !== undefined) await st.setPreviewCodec(a.preview_codec);
  if (a.preview_format !== undefined) await st.setPreviewFileFormat(a.preview_format);
  // The module doesn't expose a TimeDisplay constructor: change the current one's type and set it back.
  if (a.timecode !== undefined) {
    const td = await st.getVideoDisplayFormat();
    td.type = constant("VideoDisplayFormatType", TIMECODES[a.timecode]);
    await st.setVideoDisplayFormat(td);
  }
  if (a.audio_time !== undefined) {
    const td = await st.getAudioDisplayFormat();
    td.type = constant("AudioDisplayFormatType", AUDIO_TIMES[a.audio_time]);
    await st.setAudioDisplayFormat(td);
  }
  if (a.preview_size !== undefined) {
    const r = await st.getPreviewFrameRect();
    r.width = a.preview_size[0];
    r.height = a.preview_size[1];
    await st.setPreviewFrameRect(r);
  }
  if (a.width !== undefined || a.height !== undefined) {
    const rect = await st.getVideoFrameRect();
    if (a.width !== undefined) rect.width = a.width;
    if (a.height !== undefined) rect.height = a.height;
    await st.setVideoFrameRect(rect);
  }
  if (a.fps !== undefined) st.setVideoFrameRate(ppro.FrameRate.createWithValue(a.fps));
  await commit(p, "sequence settings", () => [seq.createSetSettingsAction(st)]);
}

async function activate(p: Project, seq: Sequence): Promise<void> {
  await p.openSequence(seq);
  if (!(await p.setActiveSequence(seq))) fail("PR_ERROR", `Premiere did not activate sequence ${seq.name}.`);
}

commands.get_sequence = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const o = await sequenceSummary(seq);
  const end = o.duration as number;
  const inP = await seq.getInPoint();
  const outP = await seq.getOutPoint();
  const pos = await seq.getPlayerPosition();
  // Left out when they span the whole sequence (Premiere's default).
  // Unset points read as a large negative sentinel (-400000 s, seen live).
  const whole = (i: number, x: number) => i <= 0 && (x <= 0 || Math.abs(x - end) < 0.001);
  if (!whole(secs(inP), secs(outP))) o.in_out = [secs(inP), secs(outP)];
  if (ppro.WorkAreaUtils) {
    const wa = [secs(ppro.WorkAreaUtils.getWorkAreaInPoint(seq)), secs(ppro.WorkAreaUtils.getWorkAreaOutPoint(seq))];
    if (!whole(wa[0], wa[1])) o.work_area = wa;
  }
  o.playhead = secs(pos);
  o.tracks = await listTracks(seq, a.tracks?.map(parseTrack), a.from, a.to);
  const markers = markerList(await ppro.Markers.getMarkers(seq));
  if (markers.length) o.markers = markers;
  if (a.settings) o.settings = await fullSettings(seq);
  return o;
};

/** The settings get_sequence leaves out by default. */
async function fullSettings(seq: Sequence): Promise<Record<string, unknown>> {
  const st = await seq.getSettings();
  const read = async <T>(f: () => T | Promise<T>) => {
    try {
      return await f();
    } catch {
      return undefined;
    }
  };
  const fieldTable = C.VideoFieldType as unknown as Record<string, number>;
  const field = await read(() => st.getVideoFieldType());
  const channels = C.AudioChannelType as unknown as Record<string, number>;
  const chType = await read(() => st.getAudioChannelType());
  return {
    timebase: await read(() => seq.getTimebase()),
    zero_point: await read(async () => secs(await seq.getZeroPoint())),
    pixel_aspect: await read(() => st.getVideoPixelAspectRatio()),
    field: Object.keys(fieldTable).find((k) => fieldTable[k] === field)?.toLowerCase(),
    audio_sample_rate: await read(async () => (await st.getAudioSampleRate()).value),
    audio_channels: await read(() => st.getAudioChannelCount()),
    audio_channel_type: Object.keys(channels).find((k) => channels[k] === chType)?.toLowerCase(),
    editing_mode: await read(() => st.getEditingMode()),
    preview_codec: await read(() => st.getPreviewCodec()),
    preview_format: await read(() => st.getPreviewFileFormat()),
    max_bit_depth: await read(() => st.getMaximumBitDepth()),
    max_render_quality: await read(() => st.getMaxRenderQuality()),
    linear_color: await read(() => st.getCompositeInLinearColor()),
    caption_tracks: await read(() => seq.getCaptionTrackCount()),
    timecode: await read(async () => {
      const t = (await st.getVideoDisplayFormat()).type;
      return Object.keys(TIMECODES).find((k) => (C.VideoDisplayFormatType as unknown as Record<string, number>)[TIMECODES[k]] === t) ?? t;
    }),
    audio_time: await read(async () => {
      const t = (await st.getAudioDisplayFormat()).type;
      return Object.keys(AUDIO_TIMES).find((k) => (C.AudioDisplayFormatType as unknown as Record<string, number>)[AUDIO_TIMES[k]] === t);
    }),
    preview_size: await read(async () => {
      const r = await st.getPreviewFrameRect();
      return [r.width, r.height];
    }),
    object_mask: await read(() => (ppro.ObjectMaskUtils ? ppro.ObjectMaskUtils.hasObjectMask(seq) : undefined)),
    effects_analyzed: await read(() => seq.isDoneAnalyzingForVideoEffects()),
  };
}

commands.create_sequence = async (a) => {
  const p = await activeProject();
  let seq: Sequence | null;
  if (a.item_ids) {
    const clips: ClipProjectItem[] = [];
    for (const id of a.item_ids) clips.push((await clipItem(p, id)).clip);
    // Premiere rejects an explicit undefined ("Illegal Parameter type", seen live): leave optional arguments out.
    seq = a.bin_id ? await p.createSequenceFromMedia(a.name, clips, ppro.ProjectItem.cast(await findBin(p, a.bin_id))) : await p.createSequenceFromMedia(a.name, clips);
  } else if (a.preset) {
    seq = typeof p.createSequenceWithPresetPath === "function" ? await p.createSequenceWithPresetPath(a.name, a.preset) : await p.createSequence(a.name, a.preset);
  } else {
    seq = await p.createSequence(a.name);
  }
  if (!seq) fail("PR_ERROR", `Premiere did not create sequence ${a.name}.`, a.preset ? "Check the preset is a .sqpreset this Premiere reads." : undefined);
  await applySize(p, seq, a);
  await activate(p, seq);
  return sequenceSummary(seq);
};

commands.set_sequence = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  if (a.activate) await activate(p, seq);
  await applySize(p, seq, a);
  // applySize may have committed: the sequence and its item are looked up again (a changed object stays invalid)
  let cur = await settled(() => findSequence(p, seq.guid.toString()));
  let item = a.name !== undefined ? await cur.getProjectItem() : null;
  await commit(
    p,
    "set sequence",
    () => {
      const actions: Action[] = [];
      if (item) actions.push(item.createSetNameAction(a.name));
      if (a.in !== undefined) actions.push(cur.createSetInPointAction(tickAt(a.in, rate)));
      if (a.out !== undefined) actions.push(cur.createSetOutPointAction(tickAt(a.out, rate)));
      return actions;
    },
    async () => {
      cur = await findSequence(p, seq.guid.toString());
      item = a.name !== undefined ? await cur.getProjectItem() : null;
    },
  );
  if (a.work_area) {
    if (!ppro.WorkAreaUtils) fail("UNSUPPORTED", "Setting the work area needs Premiere 26.5 or later.");
    if (!ppro.WorkAreaUtils.setWorkAreaInOutPoints(seq, tickAt(a.work_area[0], rate), tickAt(a.work_area[1], rate))) fail("PR_ERROR", "Premiere did not set the work area.");
  }
  if (a.playhead !== undefined && !(await seq.setPlayerPosition(tickAt(a.playhead, rate)))) fail("PR_ERROR", "Premiere did not move the playhead.");
  if (a.zero_point !== undefined) {
    let fresh = await settled(() => findSequence(p, seq.guid.toString()));
    await commit(p, "zero point", () => [fresh.createSetZeroPointAction(tickAt(a.zero_point, rate))], async () => {
      fresh = await findSequence(p, seq.guid.toString());
    });
  }
  if (a.close) {
    if (typeof p.closeSequence !== "function") fail("UNSUPPORTED", "Closing a sequence needs Premiere 26.2 or later.");
    await p.closeSequence(await findSequence(p, seq.guid.toString()));
    return { ...(await sequenceSummary(seq)), closed: true };
  }
  const o = await sequenceSummary(seq);
  const inP = await seq.getInPoint();
  const outP = await seq.getOutPoint();
  const pos = await seq.getPlayerPosition();
  const r: Record<string, unknown> = { ...o, playhead: secs(pos) };
  if (secs(inP) >= 0 && secs(outP) >= 0) r.in_out = [secs(inP), secs(outP)];
  return r;
};

commands.set_track = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const t = parseTrack(a.track);
  const track = await getTrack(seq, t);
  if (a.name !== undefined) {
    if (typeof track.createSetNameAction !== "function") fail("UNSUPPORTED", "Renaming tracks needs Premiere 26.3 or later.");
    await commit(p, "rename track", () => [track.createSetNameAction(a.name)]);
  }
  if (a.mute !== undefined && !(await track.setMute(a.mute))) fail("PR_ERROR", `Premiere did not ${a.mute ? "mute" : "unmute"} ${trackName(t)}.`);
  const now = await getTrack(seq, t);
  return { id: trackName(t), name: now.name, muted: await now.isMuted() };
};

// ---------------------------------------------------------------- markers

const MARKER_TYPES: Record<string, string> = { comment: "MARKER_TYPE_COMMENT", chapter: "MARKER_TYPE_CHAPTER", weblink: "MARKER_TYPE_WEBLINK", flvcuepoint: "MARKER_TYPE_FLVCUEPOINT" };

function markerType(name: string): string {
  const v = (ppro.Marker as unknown as Record<string, string>)[MARKER_TYPES[name]];
  if (!v) fail("BAD_ARGS", `Unknown marker type ${name}.`, "Valid: " + Object.keys(MARKER_TYPES).join(", "));
  return v;
}

function colorName(index: number): string | undefined {
  const table = C.MarkerColor as unknown as Record<string, number>;
  return Object.keys(table).filter((k) => k !== "MAGNETA").find((k) => table[k] === index)?.toLowerCase();
}

/** Markers in time order: their index is the position in this list. */
function sortedMarkers(ms: Markers): Marker[] {
  return ms.getMarkers().slice().sort((x, y) => x.getStart().seconds - y.getStart().seconds);
}

function markerInfo(m: Marker, index: number): Record<string, unknown> {
  const o: Record<string, unknown> = { index, name: m.getName(), time: secs(m.getStart()) };
  if (m.guid) o.guid = m.guid.toString();
  const d = secs(m.getDuration());
  if (d > 0) o.duration = d;
  const type = lower(m.getType());
  if (type !== "comment") o.type = type;
  const color = colorName(m.getColorIndex());
  if (color && color !== "green") o.color = color;
  const comment = m.getComments();
  if (comment) o.comment = comment;
  if (type === "weblink") {
    if (m.getUrl()) o.url = m.getUrl();
    if (m.getTarget()) o.target = m.getTarget();
  }
  return o;
}

function markerList(ms: Markers): Record<string, unknown>[] {
  return sortedMarkers(ms).map(markerInfo);
}

async function markersOf(p: Project, a: Args): Promise<{ owner: Sequence | ClipProjectItem; markers: Markers }> {
  if (a.item_id !== undefined && a.sequence_id !== undefined) fail("BAD_ARGS", "Pass sequence_id or item_id, not both.");
  const owner = a.item_id !== undefined ? (await clipItem(p, a.item_id)).clip : await findSequence(p, a.sequence_id);
  return { owner, markers: await ppro.Markers.getMarkers(owner) };
}

const markerKey = (m: Marker) => (m.guid ? m.guid.toString() : `${m.getStart().ticks}|${m.getName()}|${m.getType()}`);

/**
 * Several markers in one transaction (one undo step, all applied: seen live, 27.0, 30 at once), listed once before
 * and once after. Adding dozens one call at a time made Premiere refuse new markers for a while ("no longer valid"
 * on every createAddMarkerAction, any sequence, for many seconds; seen live, 27.0).
 */
async function addMarkers(p: Project, a: Args, markers: Markers): Promise<Record<string, unknown>> {
  const before = new Set(markers.getMarkers().map(markerKey));
  const type = markerType(a.type ?? "comment");
  const times: number[] = a.times;
  // the owner (a sequence) can be no longer valid after a transaction (seen live, 27.0): look it up again
  const fresh = async () => (await markersOf(p, a)).markers;
  await commit(p, `add ${times.length} markers`, () => times.map((t) => markers.createAddMarkerAction(a.name ?? "", type, tickAt(t), tickAt(a.duration ?? 0), a.comment ?? "")), async () => {
    markers = await fresh();
  });
  // the whole read back is retried: reading the markers themselves can fail right after the change too (seen live,
  // 27.0: beat_markers' 30 markers were added, then reading them threw "no longer valid")
  let added = await settled(async () => sortedMarkers(await fresh()).filter((m) => !before.has(markerKey(m))));
  if (!added.length) fail("PR_ERROR", "Premiere did not add the markers.");
  if (a.color) {
    let list = added;
    const keys = new Set(list.map(markerKey));
    await commit(p, "marker colours", () => list.map((m) => m.createSetColorByIndexAction(constant("MarkerColor", a.color))), async () => {
      list = sortedMarkers(await fresh()).filter((m) => keys.has(markerKey(m)));
    });
    added = await settled(async () => sortedMarkers(await fresh()).filter((m) => keys.has(markerKey(m))));
  }
  const final = added;
  return { added: final.length, times: await settled(async () => final.map((m) => secs(m.getStart()))) };
}

commands.add_marker = async (a) => {
  const p = await activeProject();
  let { owner, markers } = await markersOf(p, a);
  if (a.times) return addMarkers(p, a, markers);
  const before = new Set(markers.getMarkers().map(markerKey));
  const type = markerType(a.type ?? "comment");
  const fresh = async () => {
    ({ owner, markers } = await markersOf(p, a));
  };
  await commit(p, "add marker", () => [markers.createAddMarkerAction(a.name ?? "", type, tickAt(a.time), tickAt(a.duration ?? 0), a.comment ?? "")], fresh);
  const read = await settled(async () => {
    await fresh();
    const all = sortedMarkers(markers);
    const m = all.find((x) => !before.has(markerKey(x)));
    return { m, info: m && !a.color ? markerInfo(m, all.indexOf(m)) : null };
  });
  const added = read.m;
  if (!added) fail("PR_ERROR", "Premiere did not add the marker.");
  if (read.info) return read.info;
  // A marker changed by a transaction is no longer valid (seen live): find it again by its key.
  const key = markerKey(added);
  let target = added;
  await commit(p, "marker colour", () => [target.createSetColorByIndexAction(constant("MarkerColor", a.color))], async () => {
    await fresh();
    target = sortedMarkers(markers).find((m) => markerKey(m) === key) ?? fail("PR_ERROR", "The new marker went missing before its colour was set.");
  });
  return settled(async () => {
    await fresh();
    const list = sortedMarkers(markers);
    const same = list.find((m) => markerKey(m) === key);
    return same ? markerInfo(same, list.indexOf(same)) : { markers: list.map(markerInfo) };
  });
};

commands.edit_marker = async (a) => {
  const p = await activeProject();
  let { owner, markers } = await markersOf(p, a);
  const list = sortedMarkers(markers);
  const hit = typeof a.marker === "number" ? list[a.marker] : list.find((x) => x.guid && x.guid.toString() === a.marker);
  if (!hit) fail("NOT_FOUND", `No marker ${a.marker} (there are ${list.length}).`, "get_sequence lists the markers with their index and guid.");
  let m: Marker = hit;
  const key = markerKey(m);
  const fresh = async () => {
    ({ owner, markers } = await markersOf(p, a));
    m = sortedMarkers(markers).find((x) => markerKey(x) === key) ?? fail("NOT_FOUND", `Marker ${a.marker} went missing.`, "get_sequence lists the markers.");
  };
  if (a.delete) {
    const gone = markerInfo(m, list.indexOf(m));
    await commit(p, "delete marker", () => [markers.createRemoveMarkerAction(m)], fresh);
    return { deleted: gone };
  }
  const name: string = a.name ?? m.getName();
  await commit(p, "edit marker", () => {
    const actions: Action[] = [];
    if (a.name !== undefined) actions.push(m.createSetNameAction(a.name));
    if (a.comment !== undefined) actions.push(m.createSetCommentsAction(a.comment));
    if (a.duration !== undefined) actions.push(m.createSetDurationAction(tickAt(a.duration)));
    if (a.type !== undefined) actions.push(m.createSetTypeAction(markerType(a.type)));
    if (a.color !== undefined) actions.push(m.createSetColorByIndexAction(constant("MarkerColor", a.color)));
    if (a.time !== undefined) actions.push(markers.createMoveMarkerAction(m, tickAt(a.time)));
    return actions;
  }, fresh);
  // m is no longer valid after the transaction: match by what was read before it (read back whole, retried)
  return settled(async () => {
    const now = sortedMarkers((await markersOf(p, a)).markers);
    const same = now.find((x) => markerKey(x) === key) ?? now.find((x) => x.getName() === name);
    return same ? markerInfo(same, now.indexOf(same)) : { markers: now.map(markerInfo) };
  });
};
