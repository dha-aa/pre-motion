// Editing the timeline: place, move and trim, duplicate, delete, razor, transitions, motion graphics templates.

const mediaTypeOf = (t: TrackRef) => (t.kind === "V" ? C.MediaType.VIDEO : C.MediaType.AUDIO);

/** Ids of the clips on these tracks that start at a time (what an edit just put there); with itemId, only clips of
 * that project item (a clip already starting there is not "placed"). */
async function clipsStartingAt(seq: Sequence, refs: TrackRef[], time: number, rate: FrameRate, itemId?: string): Promise<string[]> {
  const tol = 0.5 / (rate.value || 30);
  const out: string[] = [];
  for (const t of refs) {
    if (t.index >= (await trackCount(seq, t.kind))) continue;
    for (const c of await trackClips(await getTrack(seq, t), t)) {
      if (Math.abs(c.start - time) > tol) continue;
      if (itemId !== undefined && (await c.item.getProjectItem().then((i) => i.getId(), () => "")) !== itemId) continue;
      out.push(c.id);
    }
  }
  return out;
}

commands.place_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const { found, clip } = await clipItem(p, a.item_id);
  const vt = parseTrack(a.video_track ?? "V1");
  const at = parseTrack(a.audio_track ?? "A1");
  const time = secs(tickAt(a.time ?? secs(await seq.getPlayerPosition()), rate));
  const editor = ppro.SequenceEditor.getEditor(seq);
  // A source range is the project item's in/out while it is placed; the item's own marks are put back after.
  const trim = a.in !== undefined || a.out !== undefined;
  let restore: [TickTime, TickTime] | null = null;
  if (trim) {
    restore = [await clip.getInPoint(C.MediaType.VIDEO), await clip.getOutPoint(C.MediaType.VIDEO)];
    const inT = a.in !== undefined ? tickAt(a.in) : restore[0];
    const outT = a.out !== undefined ? tickAt(a.out) : restore[1];
    await commit(p, "source in/out", () => [clip.createSetInOutPointsAction(inT, outT)]);
  }
  try {
    await commit(p, "place clip", () => [
      a.mode === "insert"
        ? editor.createInsertProjectItemAction(found.item, tickAt(time, rate), vt.index, at.index, false)
        : editor.createOverwriteItemAction(found.item, tickAt(time, rate), vt.index, at.index),
    ]);
  } finally {
    if (restore) {
      // The item changed by the first transaction is no longer valid (seen live): look it up again. If the marks
      // can't be put back, say so: every later placement of the item would take only that range (seen live, 27.0).
      const r = restore;
      try {
        const again = await settled(async () => (await clipItem(p, a.item_id)).clip);
        await commit(p, "restore source in/out", () => [again.createSetInOutPointsAction(r[0], r[1])]);
      } catch (e) {
        const was = r[0].seconds < 0 || r[1].seconds < 0 ? "none (clear_in_out)" : `${round(r[0].seconds)}-${round(r[1].seconds)} s`;
        fail(toErr(e).code, `${toErr(e).message} Premiere could not put back ${found.item.name}'s source in/out (it had ${was}).`, `Restore them with edit_media: {"item_id":"${a.item_id}",${was.startsWith("none") ? '"clear_in_out":true' : `"in":${round(r[0].seconds)},"out":${round(r[1].seconds)}`}}.`);
      }
    }
  }
  const placed = await clipsStartingAt(seq, [vt, at], time, rate, a.item_id);
  if (!placed.length) fail("PR_ERROR", `Premiere did not place ${found.item.name}.`, "Check the item has media (not offline) and the tracks exist or are the next new one.");
  return changed(seq, [vt, at], { placed });
};

commands.set_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const clips = await findClips(seq, a.clips);
  // Source points move by whole frames from where they are, in exact ticks: seconds like 4.667 land a fraction of a
  // frame off, leaving sub-frame gaps (black frames) and overlaps (transitions refused) at the cut (seen live).
  const marks = await Promise.all(clips.map(async (c) => ({ in: await c.item.getInPoint(), out: await c.item.getOutPoint() })));
  const byFrames = (cur: TickTime, target: number) =>
    ppro.TickTime.createWithTicks(String(cur.ticksNumber + Math.round((target - cur.seconds) * rate.value) * rate.ticksPerFrame));
  await commit(p, "set clip", () => {
    const actions: Action[] = [];
    for (const [i, c] of clips.entries()) {
      const it = c.item;
      if (a.in !== undefined) actions.push(it.createSetInPointAction(byFrames(marks[i].in, a.in)));
      if (a.out !== undefined) actions.push(it.createSetOutPointAction(byFrames(marks[i].out, a.out)));
      const shift = a.shift ?? (a.start !== undefined ? a.start - c.start : 0);
      if (shift) actions.push(it.createMoveAction(tickAt(shift, rate)));
      if (a.end !== undefined) actions.push(it.createSetEndAction(tickAt(a.end, rate)));
      if (a.name !== undefined) actions.push(it.createSetNameAction(a.name));
      if (a.enabled !== undefined) actions.push(it.createSetDisabledAction(!a.enabled));
    }
    return actions;
  });
  return changed(seq, clips.map((c) => c.track));
};

commands.duplicate_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const c = await findClip(seq, a.clip);
  const up = a.tracks ?? 1;
  const target: TrackRef = { kind: c.track.kind, index: c.track.index + up };
  if (target.index < 0) fail("BAD_ARGS", `There is no track ${up} below ${trackName(c.track)}.`);
  const editor = ppro.SequenceEditor.getEditor(seq);
  await commit(p, "duplicate clip", () => [editor.createCloneTrackItemAction(c.item, tickAt(a.offset ?? 0, rate), up, up, true, a.mode === "insert")]);
  const copies = await clipsStartingAt(seq, [target], secs(tickAt(c.start + (a.offset ?? 0), rate)), rate);
  return changed(seq, [c.track, target], { copy: copies[0] });
};

commands.delete_clips = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const clips = await findClips(seq, a.clips);
  const editor = ppro.SequenceEditor.getEditor(seq);
  let ok = false;
  let error: { e: unknown } | null = null;
  // The selection only lives inside its callback: the action is made and committed there.
  p.lockedAccess(() => {
    try {
      ppro.TrackItemSelection.createEmptySelection((sel) => {
        for (const c of clips) sel.addItem(c.item, true);
        const action = editor.createRemoveItemsAction(sel, !!a.ripple, C.MediaType.VIDEO, false);
        ok = p.executeTransaction((ca) => {
          ca.addAction(action);
        }, "MCP: delete clips");
        if (ok) commits++;
      });
    } catch (e) {
      error = { e };
    }
  });
  if (error) throw (error as { e: unknown }).e;
  if (!ok) fail("PR_ERROR", "Premiere did not delete the clips.", "Read get_sequence again: clip ids move after edits.");
  return changed(seq, clips.map((c) => c.track), { deleted: clips.map((c) => c.id) });
};

commands.split_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const editor = ppro.SequenceEditor.getEditor(seq) as SequenceEditor & RazorEditor;
  if (typeof editor.createRazorTrackAction !== "function") {
    fail(
      "UNSUPPORTED",
      `This Premiere (${uxp.host.version}) has no razor in its API.`,
      "Split by hand: set_clip end = the cut time on the clip, then place_clip the same item_id at that time on the same track with in = the clip's in + (cut time - its start).",
    );
  }
  let refs: TrackRef[];
  if (a.tracks) refs = a.tracks.map(parseTrack);
  else {
    refs = [];
    for (let i = 0; i < (await seq.getVideoTrackCount()); i++) refs.push({ kind: "V", index: i });
    for (let i = 0; i < (await seq.getAudioTrackCount()); i++) refs.push({ kind: "A", index: i });
  }
  for (const t of refs) await getTrack(seq, t);
  const time = tickAt(a.time, rate);
  await commit(p, "split", () => refs.map((t) => editor.createRazorTrackAction!(mediaTypeOf(t), t.index, time, true, C.MediaType.VIDEO)));
  return changed(seq, refs, { time: secs(time) });
};

/** A transition's match name from a match name or words in it ("cross dissolve"). */
async function transitionName(want: string | undefined): Promise<string> {
  const names = await ppro.TransitionFactory.getVideoTransitionMatchNames();
  const q = lower(want ?? "cross dissolve");
  const exact = names.find((n) => lower(n) === q);
  if (exact) return exact;
  const words = q.split(/\s+/).filter(Boolean);
  const hits = names.filter((n) => words.every((w) => lower(n).includes(w)));
  if (!hits.length) fail("NOT_FOUND", `No video transition matches "${want}".`, "list_effects kind transition lists them.");
  return hits.sort((x, y) => x.length - y.length)[0];
}

commands.transition = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const clips = await findClips(seq, a.clips);
  const at: string = a.at ?? "end";
  const sides = at === "both" ? [true, false] : [at === "start"];
  if (a.remove) {
    // One transition change per transaction: Premiere applies only one of several (seen live, 26.5), and the
    // clip is looked up again each time because a change leaves it invalid.
    for (const c of clips) {
      for (const start of sides) {
        const item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
        await commit(p, "remove transition", () => [item.createRemoveVideoTransitionAction(start ? C.TransitionPosition.START : C.TransitionPosition.END)]);
      }
    }
    return changed(seq, clips.map((c) => c.track));
  }
  const match = await transitionName(a.name);
  const jobs: Array<{ c: ClipAt; start: boolean; tr: unknown }> = [];
  for (const c of clips) for (const start of sides) jobs.push({ c, start, tr: await ppro.TransitionFactory.createVideoTransition(match) });
  for (const { c, start, tr } of jobs) {
    const item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
    await commit(p, "add transition", () => {
      const o = new ppro.AddTransitionOptions();
      o.setApplyToStart(start);
      o.setDuration(tickAt(a.duration ?? 0.5, rate));
      o.setForceSingleSided(!!a.single_sided);
      if (a.alignment !== undefined) o.setTransitionAlignment(a.alignment);
      return [item.createAddVideoTransitionAction(tr as Parameters<VideoClipTrackItem["createAddVideoTransitionAction"]>[0], o)];
    });
  }
  return changed(seq, clips.map((c) => c.track), { transition: match });
};

commands.insert_mogrt = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const vt = parseTrack(a.video_track ?? "V2");
  const at = parseTrack(a.audio_track ?? "A1");
  const time = secs(tickAt(a.time ?? secs(await seq.getPlayerPosition()), rate));
  const editor = ppro.SequenceEditor.getEditor(seq);
  let items: unknown[] = [];
  let error: { e: unknown } | null = null;
  p.lockedAccess(() => {
    try {
      items = a.path
        ? editor.insertMogrtFromPath(a.path, tickAt(time, rate), vt.index, at.index)
        : editor.insertMogrtFromLibrary(a.library, a.element, tickAt(time, rate), vt.index, at.index);
      if (items && items.length) commits++;
    } catch (e) {
      error = { e };
    }
  });
  if (error) {
    if (!a.path) fail("NOT_FOUND", `Premiere could not insert "${a.element}" from the library "${a.library}": ${toErr((error as { e: unknown }).e).message}`, "Check both names exactly as the Creative Cloud Libraries panel shows them, and that the library is synced.");
    throw (error as { e: unknown }).e;
  }
  if (!items || !items.length) {
    fail("PR_ERROR", `Premiere did not insert ${a.path ?? a.element}.`, a.path ? "Check it is a .mogrt made for Premiere (find_presets kind mogrt)." : "Check the Creative Cloud Library and template names.");
  }
  const placed = await clipsStartingAt(seq, [vt, at], time, rate);
  const ready = await graphicsLoaded(seq, placed.filter((id) => id.startsWith("V")));
  return changed(seq, [vt, at], { placed, ...(ready ? {} : { note: "Premiere was still loading the template: read it with get_clip in a moment." }) });
};

/** A just-inserted graphic gets its effects a moment later (seen live, 26.5.2: Vector Motion first, Text after):
 * waits until each has a text effect and the effect list stops changing, at most about 4 s. */
async function graphicsLoaded(seq: Sequence, ids: string[]): Promise<boolean> {
  const end = Date.now() + 4000;
  let last = "";
  let same = 0;
  while (Date.now() < end) {
    let sig = "";
    let text = true;
    for (const id of ids) {
      const c = await maybe(() => findClip(seq, id));
      if (!c) {
        text = false;
        continue;
      }
      const comps = await componentsOf(await chainOf(c));
      sig += comps.map((x) => `${x.match}:${x.comp.getParamCount()}`).join(",") + ";";
      if (!comps.some((x) => /Text|Capsule/.test(x.match))) text = false;
    }
    same = sig === last ? same + 1 : 0;
    last = sig;
    // Settled: with a text effect, two unchanged reads; a template without one, ten (1.5 s).
    if (same >= (text ? 2 : 10)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
