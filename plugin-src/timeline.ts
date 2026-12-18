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

/** The clips on these tracks (those that exist) overlapping a span. */
async function clipsIn(seq: Sequence, refs: TrackRef[], from: number, to: number): Promise<ClipAt[]> {
  const out: ClipAt[] = [];
  const eps = 1e-3;
  for (const t of refs) {
    if (t.index >= (await trackCount(seq, t.kind))) continue;
    for (const c of await trackClips(await getTrack(seq, t), t)) if (c.start < to - eps && c.end > from + eps) out.push(c);
  }
  return out;
}

/** Where these tracks end (0 when empty or missing). */
async function tracksEnd(seq: Sequence, refs: TrackRef[]): Promise<number> {
  let end = 0;
  for (const t of refs) {
    if (t.index >= (await trackCount(seq, t.kind))) continue;
    for (const c of await trackClips(await getTrack(seq, t), t)) end = Math.max(end, c.end);
  }
  return end;
}

/**
 * A source range into an empty span without touching the project item's in/out: the whole item goes after
 * everything on its tracks (nothing there to overwrite), its clips are trimmed to the range by whole frames, then
 * moved into place. Setting an item's in/out makes Premiere refuse changes for 4-30 s afterwards (measured live,
 * 27.0: 25 ranged placements took 133-248 s that way, 15 this way 0.2 s). A move onto clips overlaps them rather than
 * overwriting (seen live), so only an empty span takes this path. Returns false when it doesn't apply.
 */
async function placeRange(p: Project, seq: Sequence, item: ProjectItem, a: Args, vt: TrackRef, at: TrackRef, time: number, rate: FrameRate): Promise<boolean> {
  if (a.mode === "insert" || a.in === undefined || a.out === undefined) return false;
  const len = Math.round((a.out - a.in) * rate.value) / rate.value;
  if (len <= 0 || (await clipsIn(seq, [vt, at], time, time + len)).length) return false;
  const scratch = secs(tickAt(Math.ceil((await tracksEnd(seq, [vt, at])) + 1), rate));
  const editor = ppro.SequenceEditor.getEditor(seq);
  await commit(p, "place clip", () => [editor.createOverwriteItemAction(item, tickAt(scratch, rate), vt.index, at.index)]);
  const ids = await settled(() => clipsStartingAt(seq, [vt, at], scratch, rate, a.item_id));
  if (!ids.length) fail("PR_ERROR", `Premiere did not place ${item.name}.`, "Check the item has media (not offline) and the tracks exist or are the next new one.");
  // Source points move by whole frames from where they are, in exact ticks (as set_clip does).
  const byFrames = (cur: TickTime, target: number) =>
    ppro.TickTime.createWithTicks(String(cur.ticksNumber + Math.round((target - cur.seconds) * rate.value) * rate.ticksPerFrame));
  let clips = await settled(() => findClips(seq, ids));
  const look = async () => {
    clips = await findClips(seq, ids);
  };
  let marks = await settled(() => inOrder(clips, async (c) => ({ in: await c.item.getInPoint(), out: await c.item.getOutPoint() })));
  await commit(p, "trim to range", () => clips.flatMap((c, i) => [c.item.createSetInPointAction(byFrames(marks[i].in, a.in)), c.item.createSetOutPointAction(byFrames(marks[i].out, a.out))]), async () => {
    await look();
    marks = await inOrder(clips, async (c) => ({ in: await c.item.getInPoint(), out: await c.item.getOutPoint() }));
  });
  // ids stay: the clips are still the last ones on their tracks
  await settled(look);
  await commit(p, "move into place", () => clips.map((c) => c.item.createMoveAction(tickAt(time - c.start, rate))), look);
  return true;
}

commands.place_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  let { found, clip } = await clipItem(p, a.item_id);
  const vt = parseTrack(a.video_track ?? "V1");
  const at = parseTrack(a.audio_track ?? "A1");
  const time = secs(tickAt(a.time ?? secs(await seq.getPlayerPosition()), rate));
  const before = await snapshot(seq, [vt, at]);
  if (await placeRange(p, seq, found.item, a, vt, at, time, rate)) {
    const placed = await settled(() => clipsStartingAt(seq, [vt, at], time, rate, a.item_id));
    if (!placed.length) fail("PR_ERROR", `Premiere did not place ${found.item.name}.`, "Read get_sequence: the clip may have been left after the end of the sequence.");
    return changed(seq, [vt, at], { placed }, before, placed);
  }
  let editor = ppro.SequenceEditor.getEditor(seq);
  // A failed try looks the item (and the editor) up again: a changed object stays invalid (core.ts, commit).
  const fresh = async () => {
    ({ found, clip } = await clipItem(p, a.item_id));
    editor = ppro.SequenceEditor.getEditor(seq);
  };
  // A source range is the project item's in/out while it is placed; the item's own marks are put back after.
  const trim = a.in !== undefined || a.out !== undefined;
  let restore: [TickTime, TickTime] | null = null;
  if (trim) {
    restore = [await clip.getInPoint(C.MediaType.VIDEO), await clip.getOutPoint(C.MediaType.VIDEO)];
    const inT = a.in !== undefined ? tickAt(a.in) : restore[0];
    const outT = a.out !== undefined ? tickAt(a.out) : restore[1];
    await commit(p, "source in/out", () => [clip.createSetInOutPointsAction(inT, outT)], fresh);
    // That transaction left the item invalid (seen live): placing it as it was failed every try in real use.
    await settled(fresh);
  }
  try {
    await commit(
      p,
      "place clip",
      () => [
        a.mode === "insert"
          ? editor.createInsertProjectItemAction(found.item, tickAt(time, rate), vt.index, at.index, false)
          : editor.createOverwriteItemAction(found.item, tickAt(time, rate), vt.index, at.index),
      ],
      fresh,
    );
  } finally {
    if (restore) {
      // The item changed by the first transaction is no longer valid (seen live): look it up again. If the marks
      // can't be put back, say so: every later placement of the item would take only that range (seen live, 27.0).
      const r = restore;
      try {
        let again = await settled(async () => (await clipItem(p, a.item_id)).clip);
        await commit(p, "restore source in/out", () => [again.createSetInOutPointsAction(r[0], r[1])], async () => {
          again = (await clipItem(p, a.item_id)).clip;
        });
      } catch (e) {
        const was = r[0].seconds < 0 || r[1].seconds < 0 ? "none (clear_in_out)" : `${round(r[0].seconds)}-${round(r[1].seconds)} s`;
        fail(toErr(e).code, `${toErr(e).message} Premiere could not put back ${found.item.name}'s source in/out (it had ${was}).`, `Restore them with edit_media: {"item_id":"${a.item_id}",${was.startsWith("none") ? '"clear_in_out":true' : `"in":${round(r[0].seconds)},"out":${round(r[1].seconds)}`}}.`);
      }
    }
  }
  const placed = await clipsStartingAt(seq, [vt, at], time, rate, a.item_id);
  if (!placed.length) fail("PR_ERROR", `Premiere did not place ${found.item.name}.`, "Check the item has media (not offline) and the tracks exist or are the next new one.");
  return changed(seq, [vt, at], { placed }, before, placed);
};

commands.set_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const clips = await findClips(seq, a.clips);
  const before = await snapshot(seq, clips.map((c) => c.track));
  // Source points move by whole frames from where they are, in exact ticks: seconds like 4.667 land a fraction of a
  // frame off, leaving sub-frame gaps (black frames) and overlaps (transitions refused) at the cut (seen live).
  const readMarks = () => inOrder(clips, async (c) => ({ in: await c.item.getInPoint(), out: await c.item.getOutPoint() }));
  let marks = await readMarks();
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
  }, async () => {
    for (const [i, c] of clips.entries()) clips[i] = { ...c, item: (await findClip(seq, c.id)).item };
    marks = await readMarks();
  });
  // a rename or enable keeps the span: the clips are listed anyway
  return changed(seq, clips.map((c) => c.track), {}, before, a.clips);
};

commands.duplicate_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const c = await findClip(seq, a.clip);
  const up = a.tracks ?? 1;
  const target: TrackRef = { kind: c.track.kind, index: c.track.index + up };
  if (target.index < 0) fail("BAD_ARGS", `There is no track ${up} below ${trackName(c.track)}.`);
  const before = await snapshot(seq, [c.track, target]);
  const editor = ppro.SequenceEditor.getEditor(seq);
  await commit(p, "duplicate clip", () => [editor.createCloneTrackItemAction(c.item, tickAt(a.offset ?? 0, rate), up, up, true, a.mode === "insert")]);
  const copies = await clipsStartingAt(seq, [target], secs(tickAt(c.start + (a.offset ?? 0), rate)), rate);
  return changed(seq, [c.track, target], { copy: copies[0] }, before);
};

commands.delete_clips = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const clips = await findClips(seq, a.clips);
  const before = await snapshot(seq, clips.map((c) => c.track));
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
  return changed(seq, clips.map((c) => c.track), { deleted: clips.map((c) => c.id) }, before);
};

commands.split_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const editor = ppro.SequenceEditor.getEditor(seq) as SequenceEditor & RazorEditor;
  let refs: TrackRef[];
  if (a.tracks) refs = a.tracks.map(parseTrack);
  else {
    refs = [];
    for (let i = 0; i < (await seq.getVideoTrackCount()); i++) refs.push({ kind: "V", index: i });
    for (let i = 0; i < (await seq.getAudioTrackCount()); i++) refs.push({ kind: "A", index: i });
  }
  for (const t of refs) await getTrack(seq, t);
  const time = tickAt(a.time, rate);
  const before = await snapshot(seq, refs);
  if (typeof editor.createRazorTrackAction === "function") {
    await commit(p, "split", () => refs.map((t) => editor.createRazorTrackAction!(mediaTypeOf(t), t.index, time, true, C.MediaType.VIDEO)));
    return changed(seq, refs, { time: secs(time) }, before);
  }
  return splitByCloning(p, seq, refs, secs(time), rate, before);
};

/**
 * The razor, built from edits that work (Premiere 27.0 has no razor action; checked live): each clip crossing the
 * cut is cloned after the end of everything (a clone keeps its effects and keyframes, at the same timeline times:
 * seen live), the original's tail and the clone's head are trimmed to the cut (by whole frames), and the clone moves
 * into the gap. A clone of a video clip doesn't bring its audio (seen live): every crossing clip is cloned itself.
 * Trims come before the move: a move onto a clip overlaps it.
 */
async function splitByCloning(p: Project, seq: Sequence, refs: TrackRef[], time: number, rate: FrameRate, before: Snapshot): Promise<Record<string, unknown>> {
  const frame = 1 / (rate.value || 30);
  const crossing: ClipAt[] = [];
  for (const t of refs) for (const c of await trackClips(await getTrack(seq, t), t)) if (c.start < time - frame / 2 && c.end > time + frame / 2) crossing.push(c);
  if (!crossing.length) fail("NOT_FOUND", `No clip crosses ${time} s on ${refs.map(trackName).join(", ")}.`, "get_sequence shows where the clips are.");
  const nv = await seq.getVideoTrackCount();
  const na = await seq.getAudioTrackCount();
  const all: TrackRef[] = [];
  for (let i = 0; i < nv; i++) all.push({ kind: "V", index: i });
  for (let i = 0; i < na; i++) all.push({ kind: "A", index: i });
  const scratch = secs(tickAt(Math.ceil((await tracksEnd(seq, all)) + 1), rate));
  const editor = ppro.SequenceEditor.getEditor(seq);
  const ids = crossing.map((c) => c.id);
  // one clone a transaction, each clip looked up again (the last commit changed the sequence)
  for (const c of crossing) {
    let it = (await settled(() => findClip(seq, c.id))).item;
    await commit(p, "split: copy", () => [editor.createCloneTrackItemAction(it, tickAt(scratch - c.start, rate), 0, 0, true, false)], async () => {
      it = (await findClip(seq, c.id)).item;
    });
  }
  const clonesAt = async () => {
    const out: ClipAt[] = [];
    for (const c of crossing) {
      const hit = (await trackClips(await getTrack(seq, c.track), c.track)).find((x) => Math.abs(x.start - scratch) < frame / 2);
      if (!hit) fail("PR_ERROR", `Premiere did not copy ${c.id} to split it.`, `Read get_sequence: a copy may be left after ${scratch} s.`);
      out.push(hit);
    }
    return out;
  };
  let originals = await settled(() => findClips(seq, ids));
  await commit(p, "split: end the first part", () => originals.map((c) => c.item.createSetEndAction(tickAt(time, rate))), async () => {
    originals = await findClips(seq, ids);
  });
  const byFrames = (cur: TickTime, target: number) =>
    ppro.TickTime.createWithTicks(String(cur.ticksNumber + Math.round((target - cur.seconds) * rate.value) * rate.ticksPerFrame));
  let clones = await settled(clonesAt);
  let ins = await settled(() => inOrder(clones, (c) => c.item.getInPoint()));
  await commit(p, "split: start the second part", () => clones.map((c, i) => c.item.createSetInPointAction(byFrames(ins[i], ins[i].seconds + (time - crossing[i].start)))), async () => {
    clones = await clonesAt();
    ins = await inOrder(clones, (c) => c.item.getInPoint());
  });
  const look = async () => {
    clones = (await inOrder(crossing, async (c) => (await trackClips(await getTrack(seq, c.track), c.track)).at(-1)!)) as ClipAt[];
  };
  await settled(look);
  await commit(p, "split: move into place", () => clones.map((c) => c.item.createMoveAction(tickAt(time - c.start, rate))), look);
  return changed(seq, crossing.map((c) => c.track), { time, split: ids }, before);
}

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
        let item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
        await commit(p, "remove transition", () => [item.createRemoveVideoTransitionAction(start ? C.TransitionPosition.START : C.TransitionPosition.END)], async () => {
          item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
        });
      }
    }
    return changed(seq, clips.map((c) => c.track), {}, await snapshot(seq, clips.map((c) => c.track)), a.clips);
  }
  const match = await transitionName(a.name);
  const jobs: Array<{ c: ClipAt; start: boolean; tr: unknown }> = [];
  for (const c of clips) for (const start of sides) jobs.push({ c, start, tr: await ppro.TransitionFactory.createVideoTransition(match) });
  for (const { c, start, tr } of jobs) {
    let item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
    const fresh = async () => {
      item = (await findClip(seq, c.id)).item as VideoClipTrackItem;
    };
    await commit(p, "add transition", () => {
      const o = new ppro.AddTransitionOptions();
      o.setApplyToStart(start);
      o.setDuration(tickAt(a.duration ?? 0.5, rate));
      o.setForceSingleSided(!!a.single_sided);
      if (a.alignment !== undefined) o.setTransitionAlignment(a.alignment);
      return [item.createAddVideoTransitionAction(tr as Parameters<VideoClipTrackItem["createAddVideoTransitionAction"]>[0], o)];
    }, fresh);
  }
  return changed(seq, clips.map((c) => c.track), { transition: match }, await snapshot(seq, clips.map((c) => c.track)), a.clips);
};

commands.insert_mogrt = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const vt = parseTrack(a.video_track ?? "V2");
  const at = parseTrack(a.audio_track ?? "A1");
  const time = secs(tickAt(a.time ?? secs(await seq.getPlayerPosition()), rate));
  const before = await snapshot(seq, [vt, at]);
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
  return changed(seq, [vt, at], { placed, ...(ready ? {} : { note: "Premiere was still loading the template: read it with get_clip in a moment." }) }, before, placed);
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
