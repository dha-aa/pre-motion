// Effects on clips and their parameters.

type Chain = VideoComponentChain | AudioComponentChain;

interface Timing {
  start: number;
  in: number;
}

/** Effect parameters keep time from the start of the clip's media (its in point at the clip's start), not
 * the sequence's: these convert between the two. */
async function timingOf(c: ClipAt): Promise<Timing> {
  return { start: c.start, in: secs(await c.item.getInPoint()) };
}
const paramTime = (t: number, k: Timing) => tickAt(Math.max(0, k.in + (t - k.start)));
const timelineTime = (tt: TickTime, k: Timing) => round(tt.seconds - k.in + k.start);

function words(q: string | undefined): string[] {
  return lower(q ?? "").split(/\s+/).filter(Boolean);
}

commands.list_effects = async (a) => {
  const w = words(a.query);
  const keep = (...s: string[]) => w.every((x) => s.some((y) => lower(y).includes(x)));
  let all: Array<{ name?: string; match_name?: string }>;
  if (a.kind === "audio") {
    all = (await ppro.AudioFilterFactory.getDisplayNames()).filter((n) => keep(n)).map((name) => ({ name }));
  } else if (a.kind === "transition") {
    all = (await ppro.TransitionFactory.getVideoTransitionMatchNames()).filter((n) => keep(n)).map((match_name) => ({ match_name }));
  } else {
    const match = await ppro.VideoFilterFactory.getMatchNames();
    const names = await ppro.VideoFilterFactory.getDisplayNames();
    // The two lists are parallel when they are the same length.
    const paired = names.length === match.length;
    all = match.map((m, i) => (paired ? { name: names[i], match_name: m } : { match_name: m })).filter((e) => keep(e.match_name, e.name ?? ""));
  }
  const limit = a.limit ?? 60;
  return { kind: a.kind ?? "video", effects: all.slice(0, limit), ...(all.length > limit ? { more: all.length - limit } : {}) };
};

async function chainOf(c: ClipAt): Promise<Chain> {
  return c.item.getComponentChain();
}

async function componentsOf(chain: Chain): Promise<Array<{ index: number; comp: Component; name: string; match: string }>> {
  const out = [];
  for (let i = 0; i < chain.getComponentCount(); i++) {
    const comp = chain.getComponentAtIndex(i);
    out.push({ index: i, comp, name: await comp.getDisplayName(), match: await comp.getMatchName() });
  }
  return out;
}

async function findComponent(c: ClipAt, ref: number | string): Promise<{ chain: Chain; index: number; comp: Component; name: string; match: string }> {
  const chain = await chainOf(c);
  const all = await componentsOf(chain);
  let hit;
  if (typeof ref === "number") hit = all[ref];
  else {
    const q = lower(ref);
    hit = all.find((x) => lower(x.name) === q || lower(x.match) === q) ?? all.find((x) => lower(x.name).includes(q) || lower(x.match).includes(q));
  }
  if (!hit) fail("NOT_FOUND", `Clip ${c.id} has no effect ${JSON.stringify(ref)}.`, "Its effects: " + all.map((x) => `${x.index} ${x.name}`).join(", "));
  return { chain, ...hit };
}

function findParam(comp: Component, effectName: string, ref: number | string): { param: ComponentParam; index: number } {
  const n = comp.getParamCount();
  const params = Array.from({ length: n }, (_, i) => comp.getParam(i));
  let index = -1;
  if (typeof ref === "number") index = ref < n ? ref : -1;
  else {
    const q = lower(ref);
    index = params.findIndex((x) => lower(x.displayName) === q);
    if (index < 0) index = params.findIndex((x) => lower(x.displayName).includes(q));
  }
  if (index < 0) fail("NOT_FOUND", `${effectName} has no parameter ${JSON.stringify(ref)}.`, "Its parameters: " + params.map((x, i) => `${i} ${x.displayName}`).join(", "));
  return { param: params[index], index };
}

/** A parameter's value as plain JSON: numbers, booleans, text, [x,y], [r,g,b,a]. */
function plain(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === "number") return round(v, 10000);
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(plain);
  const o = v as Record<string, unknown>;
  if (typeof (o as { getText?: unknown }).getText === "function") return (o as unknown as { getText(): string }).getText();
  if ("red" in o && "green" in o && "blue" in o) return [o.red, o.green, o.blue, o.alpha ?? 1].map((x) => round(Number(x), 10000));
  if ("value" in o) return plain(o.value);
  if ("x" in o && "y" in o) return [round(Number(o.x), 10000), round(Number(o.y), 10000)];
  return String(v);
}

/** Audio levels are stored as linear gain where 0.1778 is 0 dB (seen live, 26.5): dB = 20 log10(v) + 15. */
const isLevel = (match: string, param: ComponentParam) => /^Internal (Channel )?Volume/i.test(match) && param.displayName.trim() !== "" && !/^(mute|bypass)$/i.test(param.displayName);
const toDb = (v: unknown) => (typeof v === "number" ? (v > 0 ? round(Math.max(-96, 20 * Math.log10(v) + 15), 100) : -96) : v);
const fromDb = (db: unknown) => (typeof db === "number" ? (db <= -96 ? 0 : Math.pow(10, (db - 15) / 20)) : db);

/** Opacity's Blend Mode codes are the modes' names in alphabetical order (each checked live against its
 * formula, 26.5), then subtract and divide; 18 is normal. */
const BLEND_MODES = [
  "color", "color burn", "color dodge", "darken", "darker color", "difference", "dissolve", "exclusion", "hard light", "hard mix", "hue", "lighten", "lighter color",
  "linear burn", "linear dodge", "linear light", "luminosity", "multiply", "normal", "overlay", "pin light", "saturation", "screen", "soft light", "vivid light", "subtract", "divide",
];
const isBlend = (match: string, param: ComponentParam) => match === "AE.ADBE Opacity" && param.displayName === "Blend Mode";

function blendCode(v: unknown): number {
  if (typeof v !== "string") return v as number;
  const q = lower(v).replace(/[_-]/g, " ").replace(/^add$/, "linear dodge");
  const i = BLEND_MODES.indexOf(q);
  if (i < 0) fail("BAD_ARGS", `No blend mode "${v}".`, "One of: " + BLEND_MODES.join(", ") + ".");
  return i;
}

async function paramInfo(param: ComponentParam, index: number, at: TickTime, k: Timing, match: string): Promise<Record<string, unknown>> {
  const o: Record<string, unknown> = { index, name: param.displayName };
  try {
    const v = plain(await param.getValueAtTime(at));
    o.value = isLevel(match, param) ? toDb(v) : isBlend(match, param) && typeof v === "number" ? (BLEND_MODES[v] ?? v) : v;
  } catch {
    // a group heading or a parameter with no value of its own
  }
  if (param.isTimeVarying()) o.keyframes = param.getKeyframeListAsTickTimes().map((t) => timelineTime(t, k));
  return o;
}

/** Premiere's internal parameters (seen live, 26.5): stored data, unused slots, Lumetri's analysis results. */
const INTERNAL = /^(Blob|unused|Embedded LUTs|Media Embedded .*|SemanticAutoTone Progress|Auto Tone Analytics Data|LUTAsset|LookAsset|Custom Layer|SpeedGrade Custom)$/;

/** The parameters get_clip shows: named ones; without `all`, not the internal ones, not Opacity's second Blend
 * Mode (it changes nothing, seen live), and not Lumetri's that have no value (curves, wheels and headings). */
async function shownParams(x: { comp: Component; match: string }, at: TickTime, k: Timing, all: boolean): Promise<Array<Record<string, unknown>>> {
  const params = [];
  let blend = false;
  // Unnamed parameters are Premiere's internal placeholders (spacers, extra channels): left out, indexes kept.
  for (let i = 0; i < x.comp.getParamCount(); i++) {
    const pr = x.comp.getParam(i);
    const name = pr.displayName.trim();
    if (!name) continue;
    if (!all && INTERNAL.test(name)) continue;
    if (isBlend(x.match, pr)) {
      if (blend && !all) continue;
      blend = true;
    }
    const info = await paramInfo(pr, i, at, k, x.match);
    if (!all && x.match === LUMETRI && info.value === undefined && !("keyframes" in info)) continue;
    params.push(info);
  }
  return params;
}

commands.get_clip = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const c = await findClip(seq, a.clip);
  const k = await timingOf(c);
  const at = paramTime(a.time ?? c.start, k);
  const chain = await chainOf(c);
  const comps = a.effect !== undefined ? [await findComponent(c, a.effect)] : await componentsOf(chain);
  const effects = [];
  for (const x of comps) effects.push({ index: x.index, name: x.name, match_name: x.match, params: await shownParams(x, at, k, a.all === true) });
  return { clip: await clipInfo(c), effects };
};

// ---------------------------------------------------------------- grade: Lumetri Color by name

const LUMETRI = "AE.ADBE Lumetri";

/** Lumetri settings by name: [section heading, parameter name, default]. Lumetri repeats names (Saturation,
 * Temperature, Contrast, Sharpen are in several sections), so each is the first with its name after its heading. */
const GRADE: Record<string, [string, string, number]> = {
  temperature: ["Basic Correction", "Temperature", 0],
  tint: ["Basic Correction", "Tint", 0],
  saturation: ["Basic Correction", "Saturation", 100],
  exposure: ["Basic Correction", "Exposure", 0],
  contrast: ["Basic Correction", "Contrast", 0],
  highlights: ["Basic Correction", "Highlights", 0],
  shadows: ["Basic Correction", "Shadows", 0],
  whites: ["Basic Correction", "Whites", 0],
  blacks: ["Basic Correction", "Blacks", 0],
  faded_film: ["Creative", "Faded Film", 0],
  sharpen: ["Creative", "Sharpen", 0],
  vibrance: ["Creative", "Vibrance", 0],
  creative_saturation: ["Creative", "Saturation", 100],
  vignette: ["Vignette", "Amount", 0],
  vignette_midpoint: ["Vignette", "Midpoint", 50],
  vignette_roundness: ["Vignette", "Roundness", 0],
  vignette_feather: ["Vignette", "Feather", 50],
};

function gradeParams(comp: Component): Record<string, { param: ComponentParam; index: number }> {
  const names = Array.from({ length: comp.getParamCount() }, (_, i) => comp.getParam(i).displayName.trim());
  const out: Record<string, { param: ComponentParam; index: number }> = {};
  for (const [key, [section, name]] of Object.entries(GRADE)) {
    const from = names.indexOf(section);
    const i = from < 0 ? -1 : names.indexOf(name, from + 1);
    if (i < 0) fail("PR_ERROR", `This Lumetri Color has no ${section} > ${name}.`, "get_clip with all shows its parameters; set_param sets one by index.");
    out[key] = { param: comp.getParam(i), index: i };
  }
  return out;
}

async function lumetris(c: ClipAt): Promise<Array<{ index: number; comp: Component }>> {
  return (await componentsOf(await chainOf(c))).filter((x) => x.match === LUMETRI);
}

/** The settings that differ from their defaults. */
async function gradeValues(comp: Component, at: TickTime): Promise<Record<string, number>> {
  const ps = gradeParams(comp);
  const out: Record<string, number> = {};
  for (const [key, { param }] of Object.entries(ps)) {
    const v = plain(await param.getValueAtTime(at));
    if (typeof v === "number" && Math.abs(v - GRADE[key][2]) > 1e-4) out[key] = v;
  }
  return out;
}

commands.grade = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const clips = await findClips(seq, a.clips);
  if (clips.some((c) => c.track.kind !== "V")) fail("BAD_ARGS", "Lumetri Color grades video clips.", "Pass V clips.");
  const settings = (a.settings ?? {}) as Record<string, number>;
  const which = (a.lumetri ?? 1) as number;
  // A clip without that Lumetri Color gets one appended first (its own undo step).
  const missing: Array<{ chain: Chain; comp: unknown }> = [];
  for (const c of clips) {
    const have = (await lumetris(c)).length;
    if (have < which - 1) fail("NOT_FOUND", `Clip ${c.id} has ${have} Lumetri Color; there is no number ${which} to add after.`, `Use lumetri ${have + 1} to add one.`);
    if (have === which - 1) missing.push({ chain: await chainOf(c), comp: await ppro.VideoFilterFactory.createComponent(LUMETRI) });
  }
  if (missing.length) await commit(p, "add Lumetri Color", () => missing.map((m) => (m.chain as VideoComponentChain).createAppendComponentAction(m.comp as Component)));
  const writes = Object.keys(settings).length || a.reset;
  if (writes) {
    // Every clip's settings in one transaction: one undo step (seen live, several parameters apply together).
    const look = async () => {
      const out = [];
      for (const id of a.clips as string[]) {
        const comp = (await lumetris(await findClip(seq, id)))[which - 1].comp;
        out.push(gradeParams(comp));
      }
      return out;
    };
    let targets = await settled(look);
    await commit(
      p,
      "grade",
      () =>
        targets.flatMap((ps) =>
          Object.entries(ps)
            .filter(([key]) => key in settings || a.reset)
            .map(([key, { param }]) => param.createSetValueAction(param.createKeyframe(key in settings ? settings[key] : GRADE[key][2]), true)),
        ),
      async () => {
        targets = await look();
      },
    );
  }
  const out = [];
  for (const id of a.clips as string[]) {
    const c = await findClip(seq, id);
    const k = await timingOf(c);
    const l = await settled(async () => (await lumetris(c))[which - 1]);
    out.push({ clip: c.id, effect: l.index, grade: await settled(() => gradeValues(l.comp, paramTime(c.start, k))) });
  }
  return { ...(missing.length ? { added: missing.length } : {}), clips: out };
};

/** A video effect's match name from a match name, display name or words in either. */
async function videoEffect(want: string): Promise<string> {
  const match = await ppro.VideoFilterFactory.getMatchNames();
  const names = await ppro.VideoFilterFactory.getDisplayNames();
  const q = lower(want);
  const exact = match.find((m) => lower(m) === q);
  if (exact) return exact;
  if (names.length === match.length) {
    const i = names.findIndex((n) => lower(n) === q);
    if (i >= 0) return match[i];
  }
  const w = words(want);
  const hits = match.filter((m, i) => w.every((x) => lower(m).includes(x) || (names.length === match.length && lower(names[i]).includes(x))));
  if (!hits.length) fail("NOT_FOUND", `No video effect matches "${want}".`, "list_effects lists them with their match names.");
  return hits.sort((x, y) => x.length - y.length)[0];
}

commands.apply_effect = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const clips = await findClips(seq, a.clips);
  const video = clips.some((c) => c.track.kind === "V");
  if (video && clips.some((c) => c.track.kind === "A")) fail("BAD_ARGS", "Video and audio clips need different effects: one call for each.");
  const match = video ? await videoEffect(a.effect) : a.effect;
  const jobs: Array<{ chain: Chain; comp: unknown }> = [];
  for (const c of clips) {
    const comp = video ? await ppro.VideoFilterFactory.createComponent(match) : await ppro.AudioFilterFactory.createComponentByDisplayName(a.effect, c.item as AudioClipTrackItem);
    if (!comp) fail("NOT_FOUND", `Premiere has no ${video ? "video" : "audio"} effect "${a.effect}".`, `list_effects kind ${video ? "video" : "audio"} lists them.`);
    jobs.push({ chain: await chainOf(c), comp });
  }
  await commit(
    p,
    "apply effect",
    () =>
      jobs.map((j) => {
        const chain = j.chain as VideoComponentChain;
        return a.index !== undefined ? chain.createInsertComponentAction(j.comp as Component, a.index) : chain.createAppendComponentAction(j.comp as Component);
      }),
    async () => {
      for (const [i, c] of clips.entries()) jobs[i].chain = await chainOf(await findClip(seq, c.id));
    },
  );
  const out = [];
  for (const c of clips) out.push({ clip: c.id, effects: (await componentsOf(await chainOf(c))).map((x) => `${x.index} ${x.name}`) });
  return { effect: match, clips: out };
};

commands.remove_effect = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const clips = await findClips(seq, a.clips);
  const found: Array<Awaited<ReturnType<typeof findComponent>>> = [];
  for (const c of clips) found.push(await findComponent(c, a.effect));
  // The API removes even Motion (seen live), which leaves a clip Premiere's UI can't repair: refuse built-ins.
  const builtIn = found.find((f) => BUILT_IN.test(f.match));
  if (builtIn) fail("BAD_ARGS", `${builtIn.name} is built into every clip and can't be removed.`, "set_param it instead (e.g. Opacity 0, Scale 100, Level -96 dB).");
  await commit(
    p,
    "remove effect",
    () => found.map((f) => (f.chain as VideoComponentChain).createRemoveComponentAction(f.comp)),
    async () => {
      for (const [i, c] of clips.entries()) found[i] = await findComponent(await findClip(seq, c.id), found[i].index);
    },
  );
  return { removed: found[0].name, clips: clips.map((c) => c.id) };
};

/** A value as the parameter's type wants it; a MOGRT text parameter keeps its styling and takes new text. */
async function paramValue(param: ComponentParam, v: unknown): Promise<unknown> {
  if (typeof v === "string") {
    const start = (await maybe(() => param.getStartValue())) as unknown;
    if (start && typeof (start as { setText?: unknown }).setText === "function") {
      (start as { setText(t: string): boolean }).setText(v);
      return start;
    }
    const current = start && typeof start === "object" ? (start as { value?: unknown }).value : start;
    if (typeof current === "string") return v;
    // Premiere 27.0: a template's text takes a MogrtText built here (Adobe's reference). A Premiere text layer's
    // Source Text (every template shipped with Premiere, Type tool titles) takes Premiere's internal ArbData
    // instead, which the API can't build: "an ArbData value is required" (seen live, 27.0). Before 27.0 there is
    // no MogrtText and Premiere rejects every value (seen live, 26.5.2).
    const MT = (ppro as unknown as { MogrtText?: new () => { setText(t: string): boolean } }).MogrtText;
    const panel = "Change it in the Essential Graphics panel. For captions, write an SRT with the captions tool and drag it onto the timeline.";
    if (!MT) fail("UNSUPPORTED", `${param.displayName} can't be set from a script before Premiere 27.0 (it has no MogrtText).`, panel);
    const text = new MT!();
    text.setText(v);
    try {
      param.createKeyframe(text as never);
    } catch (e) {
      if (/ArbData/i.test(toErr(e).message)) {
        fail(
          "UNSUPPORTED",
          `${param.displayName} is a Premiere text layer: its text can't be set from a script, even in Premiere 27 (it takes Premiere's internal text data, which the API can't build).`,
          `${panel} Templates made in After Effects with the text as an Essential Graphics property can be set (Premiere 27+).`,
        );
      }
      fail("UNSUPPORTED", `${param.displayName} doesn't take text.`, "get_clip shows the parameter's value type.");
    }
    return text;
  }
  if (Array.isArray(v)) {
    if (v.length === 2) return new ppro.PointF(v[0], v[1]);
    return new ppro.Color(v[0], v[1], v[2], v.length > 3 ? v[3] : 1);
  }
  return v;
}

/** The parameter's keyframe nearest a timeline time (within half a frame), as Premiere's exact time. */
function keyAt(param: ComponentParam, t: number, k: Timing): TickTime | null {
  const want = paramTime(t, k).seconds;
  const hit = param.getKeyframeListAsTickTimes().find((x) => Math.abs(x.seconds - want) < 0.021);
  return hit ?? null;
}

commands.edit_keyframes = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const c = await findClip(seq, a.clip);
  const k = await timingOf(c);
  const lookup = () =>
    settled(async () => {
      const f = await findComponent(await findClip(seq, a.clip), a.effect);
      return { f, ...findParam(f.comp, f.name, a.param) };
    });
  let { f, param } = await lookup();
  const changed: string[] = [];
  let pr = param;
  const fresh = async () => {
    pr = (await lookup()).param;
  };
  if (a.delete === "all") {
    if (pr.isTimeVarying()) {
      await commit(p, "delete keyframes", () => [pr.createSetTimeVaryingAction(false)], fresh);
      changed.push("all deleted");
    }
  } else if (Array.isArray(a.delete)) {
    for (const t of a.delete as number[]) {
      await fresh();
      const at = keyAt(pr, t, k);
      if (!at) fail("NOT_FOUND", `No keyframe at ${t} s.`, "edit_keyframes without changes lists them.");
      await commit(p, "delete keyframe", () => [pr.createRemoveKeyframeAction(at, true)], fresh);
      changed.push(`deleted ${t}`);
    }
  }
  if (a.from !== undefined) {
    await fresh();
    await commit(p, "delete keyframes", () => [pr.createRemoveKeyframeRangeAction(paramTime(a.from, k), paramTime(a.to, k), true)], fresh);
    changed.push(`deleted ${a.from}-${a.to}`);
  }
  if (a.ease) {
    await fresh();
    const at = a.times ? (a.times as number[]).map((t) => keyAt(pr, t, k) ?? fail("NOT_FOUND", `No keyframe at ${t} s.`)) : pr.getKeyframeListAsTickTimes();
    await commit(p, "keyframe interpolation", () => at.map((t) => pr.createSetInterpolationAtKeyframeAction(t, constant("InterpolationMode", EASE[a.ease]), true)), fresh);
    changed.push(`${a.ease} on ${at.length}`);
  }
  ({ f, param } = await lookup());
  const db = isLevel(f.match, param);
  const modes = C.InterpolationMode as unknown as Record<string, number>;
  const keyframes = [];
  if (param.isTimeVarying()) {
    for (const t of param.getKeyframeListAsTickTimes()) {
      const kf = param.getKeyframePtr(t);
      const v = plain(kf.value);
      const mode = await maybe(() => kf.getTemporalInterpolationMode());
      const ease = Object.keys(modes).find((m) => modes[m] === mode);
      keyframes.push({ time: timelineTime(t, k), value: db ? toDb(v) : v, ...(ease ? { ease: lower(ease) } : {}) });
    }
  }
  return { clip: c.id, effect: f.name, param: param.displayName, ...(changed.length ? { changed } : {}), keyframes };
};

/** Effects every clip has (match names as seen live, 26.5). */
const BUILT_IN = /^(AE\.ADBE (Motion|Opacity|Time Remapping)|Internal (Channel )?Volume|Internal .*Panner)/i;

const EASE: Record<string, string> = { linear: "LINEAR", bezier: "BEZIER", hold: "HOLD" };

commands.set_param = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const c = await findClip(seq, a.clip);
  const k = await timingOf(c);
  // A parameter changed by a transaction can be invalid afterwards (seen live): each step looks it up again.
  const lookup = () =>
    settled(async () => {
      const f = await findComponent(await findClip(seq, a.clip), a.effect);
      return { f, ...findParam(f.comp, f.name, a.param) };
    });
  let { f, param, index } = await lookup();
  const db = isLevel(f.match, param);
  if (isBlend(f.match, param)) {
    if (a.keyframes) fail("UNSUPPORTED", "A blend mode can't be animated.", "Pass value.");
    a.value = blendCode(a.value);
  }
  const make = (pr: ComponentParam, v: unknown) => pr.createKeyframe(v as Parameters<ComponentParam["createKeyframe"]>[0]);
  if (a.keyframes === undefined) {
    const v = await paramValue(param, db ? fromDb(a.value) : a.value);
    let pr = param;
    const fresh = async () => {
      pr = (await lookup()).param;
    };
    if (pr.isTimeVarying()) {
      await commit(p, "stop animation", () => [pr.createSetTimeVaryingAction(false)], fresh);
      await fresh();
    }
    await commit(p, "set parameter", () => [pr.createSetValueAction(make(pr, v), true)], fresh);
  } else {
    if (!(await param.areKeyframesSupported())) fail("UNSUPPORTED", `${f.name} ${param.displayName} can't be animated.`, "Pass value instead of keyframes.");
    const kfs: Array<{ time: TickTime; value: unknown; ease: string }> = [];
    for (const kf of a.keyframes) kfs.push({ time: paramTime(kf.time, k), value: await paramValue(param, db ? fromDb(kf.value) : kf.value), ease: kf.ease ?? "bezier" });
    // Turning animation off drops the old keyframes; then the new ones, then their interpolation. Three
    // transactions: in one, Premiere drops part of it (seen live, 27.0: the keyframes after a clear, or the
    // interpolation of keyframes added in it). Each commit looks the parameter up again when it has to retry.
    let pr = param;
    const fresh = async () => {
      pr = (await lookup()).param;
    };
    await commit(p, "clear keyframes", () => (pr.isTimeVarying() ? [pr.createSetTimeVaryingAction(false), pr.createSetTimeVaryingAction(true)] : [pr.createSetTimeVaryingAction(true)]), fresh);
    await fresh();
    await commit(
      p,
      "add keyframes",
      () =>
        kfs.map((x) => {
          const kf = make(pr, x.value);
          kf.position = x.time;
          return pr.createAddKeyframeAction(kf);
        }),
      fresh,
    );
    await fresh();
    await commit(p, "keyframe interpolation", () => kfs.map((x) => pr.createSetInterpolationAtKeyframeAction(x.time, constant("InterpolationMode", EASE[x.ease]), true)), fresh);
  }
  const now = await lookup();
  return { clip: c.id, effect: now.f.name, param: await settled(() => paramInfo(now.param, now.index, paramTime(c.start, k), k, now.f.match)) };
};
