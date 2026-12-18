// A fake Premiere Pro: the parts of require("premierepro") the plugin calls, behaving as Adobe's docs describe.
// It enforces what real Premiere enforces: actions are made inside project.lockedAccess (26.3+) and only change
// anything when committed by executeTransaction. When real Premiere behaves differently, fix this first.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pngBytes } from "./png.ts";

const TICKS = 254016000000;

export class TickTime {
  readonly ticksNumber: number;
  constructor(ticks = 0) {
    this.ticksNumber = Math.round(ticks);
  }
  static createWithSeconds(s: number) {
    return new TickTime(s * TICKS);
  }
  static createWithTicks(t: string) {
    return new TickTime(Number(t));
  }
  static TIME_ZERO = new TickTime(0);
  get seconds() {
    return this.ticksNumber / TICKS;
  }
  get ticks() {
    return String(this.ticksNumber);
  }
  alignToNearestFrame(rate: FrameRate) {
    return TickTime.createWithSeconds(Math.round(this.seconds * rate.value) / rate.value);
  }
}

export class FrameRate {
  value = 30;
  get ticksPerFrame() {
    return TICKS / this.value;
  }
  static createWithValue(v: number) {
    const f = new FrameRate();
    f.value = v;
    return f;
  }
}

export class Guid {
  private readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

class PointF {
  x: number;
  y: number;
  constructor(x: number = 0, y: number = 0) {
    this.x = x;
    this.y = y;
  }
}

class Color {
  red: number;
  green: number;
  blue: number;
  alpha: number;
  constructor(red: number = 0, green: number = 0, blue: number = 0, alpha: number = 1) {
    this.red = red;
    this.green = green;
    this.blue = blue;
    this.alpha = alpha;
  }
}

class MogrtText {
  private text = "";
  getText() {
    return this.text;
  }
  setText(t: string) {
    this.text = t;
    return true;
  }
}

const CONSTANTS = {
  MediaType: { ANY: 0, DATA: 1, VIDEO: 2, AUDIO: 3 },
  TrackItemType: { EMPTY: 0, CLIP: 1, TRANSITION: 2, PREVIEW: 3, FEEDBACK: 4 },
  TransitionPosition: { START: 0, END: 1 },
  ExportType: { QUEUE_TO_AME: 0, QUEUE_TO_APP: 1, IMMEDIATELY: 2 },
  InterpolationMode: { BEZIER: 0, HOLD: 1, LINEAR: 2, TIME: 3, TIME_TRANSITION_END: 4, TIME_TRANSITION_START: 5 },
  MarkerColor: { GREEN: 0, RED: 1, MAGNETA: 2, MAGENTA: 2, ORANGE: 3, YELLOW: 4, BLUE: 5, CYAN: 6 },
  ProjectItemColorLabel: Object.fromEntries(
    ["VIOLET", "IRIS", "CARIBBEAN", "LAVENDER", "CERULEAN", "FOREST", "ROSE", "MANGO", "PURPLE", "BLUE", "TEAL", "MAGENTA", "TAN", "GREEN", "BROWN", "YELLOW"].map((k, i) => [k, i]),
  ),
  ContentType: { ANY: 0, SEQUENCE: 1, MEDIA: 2 },
  SequenceOperation: { APPLYCUT: "ApplyCut", CREATEMARKER: "CreateMarker", CREATESUBCLIP: "CreateSubclip" },
  PropertyType: { PERSISTENT: 0, NON_PERSISTENT: 1 },
  PreferenceKey: { AUTO_PEAK_GENERATION: "autoPeak", IMPORT_WORKSPACE: "importWorkspace", SHOW_QUICKSTART_DIALOG: "quickstart" },
  ScratchDiskFolderType: { CAPTURE: 0, AUDIO_PREVIEW: 1, VIDEO_PREVIEW: 2, AUTO_SAVE: 3, CCL_LIBRARIES: 4, CAPSULE_MEDIA: 5 },
  ScratchDiskFolder: { SAME_AS_PROJECT: "same", MY_DOCUMENTS: "docs" },
  VideoFieldType: { PROGRESSIVE: 0, UPPER_FIRST: 1, LOWER_FIRST: 2 },
  AudioChannelType: { MONO: 0, STEREO: 1, SURROUND_51: 2, MULTI: 3 },
  ProjectEvent: { OPENED: "pOpened", CLOSED: "pClosed", DIRTY: "pDirty", ACTIVATED: "pActivated", PROJECT_ITEM_SELECTION_CHANGED: "pSelection" },
  SequenceEvent: { ACTIVATED: "sActivated", CLOSED: "sClosed", SELECTION_CHANGED: "sSelection" },
  EncoderEvent: { RENDER_COMPLETE: "rComplete", RENDER_ERROR: "rError", RENDER_CANCEL: "rCancel", RENDER_QUEUE: "rQueue", RENDER_PROGRESS: "rProgress" },
  OperationCompleteEvent: { IMPORT_MEDIA_COMPLETE: "importDone", EXPORT_MEDIA_COMPLETE: "exportDone" },
  AAFExportAudioFormat: { AIFF: 0, WAV: 1 },
  MetadataType: { INTEGER: 0, REAL: 1, TEXT: 2, BOOLEAN: 3 },
  C2PAManifestLocation: { CLOUD: 0, EMBEDDED: 1, NONE: 2, SIDE_CAR: 3 },
  VideoDisplayFormatType: { FPS_23_976: 0, FPS_25: 1, FPS_29_97: 2, FPS_29_97_NON_DROP: 3, FEET_FRAME_16mm: 4, FEET_FRAME_35mm: 5, FRAMES: 6 },
  AudioDisplayFormatType: { SAMPLE_RATE: 0, MILLISECONDS: 1 },
};

/** Footage interpretation enums live on the FootageInterpretation object itself. */
const FI = { ALPHACHANNEL_NONE: 0, ALPHACHANNEL_STRAIGHT: 1, ALPHACHANNEL_PREMULTIPLIED: 2, ALPHACHANNEL_IGNORE: 3, FIELD_TYPE_DEFAULT: 0, FIELD_TYPE_PROGRESSIVE: 1, FIELD_TYPE_UPPERFIRST: 2, FIELD_TYPE_LOWERFIRST: 3 };

/** Premiere rejects an explicit undefined argument (seen live): the fake does too. */
function noUndefined(args: ArrayLike<unknown>, what: string): void {
  for (let i = 0; i < args.length; i++) if (args[i] === undefined) throw new Error(`${what}: Illegal Parameter type`);
}

const ITEM_TYPES = { TYPE_BIN: 1, TYPE_CLIP: 2, TYPE_COMPOUND: 3, TYPE_FILE: 4, TYPE_ROOT: 5, TYPE_STYLE: 6 };

// ---------------------------------------------------------------- actions and the lock

interface Action {
  apply(): void;
}

export interface FakeState {
  locked: boolean;
  transactions: string[];
  razor: boolean;
  nextId: number;
  /** Premiere 27's MogrtText (graphic text settable); 26.5 has none. */
  mogrtText: boolean;
  /** The open project's root bin (subclips go next to their clip). */
  root?: Item;
  /** Premiere settling after a transaction (seen live, 27.0): the next parameter action made throws "no longer
   * valid" once, even from a freshly looked-up parameter. Only with fakePremiere({ settling: true }). */
  settling?: boolean;
  stale?: boolean;
  /** Settling, for reads: the next clip read throws once (seen live, 27.0: a command sent right after another). */
  staleRead?: boolean;
  /** Settling, for markers: the next marker list read throws once (seen live, 27.0: beat_markers' markers were
   * added, then reading them back threw "no longer valid"). */
  staleMarkers?: boolean;
  /** Tests: actions (by method name) Premiere refuses with "no longer valid", however long the plugin waits. */
  refuse?: (what: string) => boolean;
}

function guard(state: FakeState, what: string): void {
  if (!state.locked) throw new Error(`${what}: actions must be created inside project.lockedAccess`);
  // a test can make Premiere refuse an action for good (a jam that outlasts every retry)
  if (state.refuse?.(what)) throw new Error("The script object is no longer valid.");
}

/** A parameter action made while Premiere is still settling from the last transaction (settling mode). The object
 * that was refused stays refused until it is looked up again (getParam): in real use, retrying with the same
 * parameter failed for 8 s straight (set_param keyframes, 91 of 201 calls, Premiere 27.0), so a fresh lookup is
 * what the plugin must do. */
function settle(state: FakeState, param?: { lost?: boolean }): void {
  if (param?.lost) throw new Error("The script object is no longer valid.");
  if (state.stale) {
    state.stale = false;
    if (param) param.lost = true;
    throw new Error("The script object is no longer valid.");
  }
}

// ---------------------------------------------------------------- effects

class Param {
  value: unknown;
  timeVarying = false;
  keyframes = new Map<number, unknown>();
  interp = new Map<number, number>();
  private readonly state: FakeState;
  readonly displayName: string;
  readonly animatable: boolean;
  /** A Premiere text layer's Source Text (seen live, 26.5.2 and 27.0): unreadable and unwritable from a script.
   * 27.0 has MogrtText, but this parameter takes Premiere's internal ArbData, which the API can't build. */
  sealedText = false;
  /** Refused while Premiere settled: invalid until looked up again (settle). */
  lost = false;
  constructor(state: FakeState, displayName: string, value: unknown, animatable: boolean = true) {
    this.state = state;
    this.displayName = displayName;
    this.animatable = animatable;
    this.value = value;
  }
  isTimeVarying() {
    return this.timeVarying;
  }
  async areKeyframesSupported() {
    return this.animatable;
  }
  async getStartValue() {
    if (this.sealedText) return null;
    if (this.value instanceof MogrtText) {
      const copy = new MogrtText();
      copy.setText(this.value.getText());
      return copy;
    }
    return { value: this.value };
  }
  private stored(v: unknown): unknown {
    if (v instanceof PointF) return [v.x, v.y];
    if (v instanceof Color) return [v.red, v.green, v.blue, v.alpha];
    return v;
  }
  async getValueAtTime(t: TickTime) {
    if (!t) throw new Error("getValueAtTime needs a time");
    if (this.sealedText) {
      throw new Error(
        this.state.mogrtText
          ? "getValueAtTime() is not supported for Color, MogrtText, or MogrtComment type component parameters. Use getStartValue() to get the current value of component parameters of those types."
          : "getValueAtTime is not supported for these value types. Use GetKeyframeAtTime to get a keyframe object at time.",
      );
    }
    if (!this.timeVarying || !this.keyframes.size) return { value: this.value instanceof MogrtText ? this.value.getText() : this.value };
    const keys = [...this.keyframes.keys()].sort((x, y) => x - y);
    const before = keys.filter((k) => k <= t.ticksNumber).pop() ?? keys[0];
    return { value: this.keyframes.get(before) };
  }
  createKeyframe(v: unknown) {
    if (this.sealedText && this.state.mogrtText) throw new Error("createKeyframe: an ArbData value is required for this parameter.");
    if (this.sealedText || (typeof v === "string" && typeof this.value !== "string")) throw new Error("Illegal Parameter type");
    if (v instanceof MogrtText && !(this.value instanceof MogrtText)) throw new Error("Illegal Parameter type");
    if (typeof this.value === "number" && typeof v !== "number") throw new Error(`createKeyframe: ${this.displayName} takes a number`);
    return { value: { value: this.stored(v) }, position: TickTime.TIME_ZERO, raw: v };
  }
  createSetValueAction(kf: { raw: unknown }): Action {
    guard(this.state, "createSetValueAction");
    settle(this.state, this);
    return { apply: () => (this.value = kf.raw instanceof MogrtText ? kf.raw : this.stored(kf.raw)) };
  }
  createSetTimeVaryingAction(on: boolean): Action {
    guard(this.state, "createSetTimeVaryingAction");
    settle(this.state, this);
    return {
      apply: () => {
        this.timeVarying = on;
        if (!on) {
          this.keyframes.clear();
          this.interp.clear();
        }
      },
    };
  }
  createAddKeyframeAction(kf: { value: { value: unknown }; position: TickTime }): Action {
    guard(this.state, "createAddKeyframeAction");
    settle(this.state, this);
    return {
      apply: () => {
        if (!this.timeVarying) throw new Error("keyframe on a parameter that is not time varying");
        this.keyframes.set(kf.position.ticksNumber, kf.value.value);
      },
    };
  }
  createSetInterpolationAtKeyframeAction(t: TickTime, mode: number): Action {
    guard(this.state, "createSetInterpolationAtKeyframeAction");
    settle(this.state, this);
    return {
      apply: () => {
        if (!this.keyframes.has(t.ticksNumber)) throw new Error("no keyframe at that time");
        this.interp.set(t.ticksNumber, mode);
      },
    };
  }
  createRemoveKeyframeAction(t: TickTime): Action {
    guard(this.state, "createRemoveKeyframeAction");
    return {
      apply: () => {
        if (!this.keyframes.delete(t.ticksNumber)) throw new Error("no keyframe there");
      },
    };
  }
  createRemoveKeyframeRangeAction(a: TickTime, b: TickTime): Action {
    guard(this.state, "createRemoveKeyframeRangeAction");
    return {
      apply: () => {
        for (const k of [...this.keyframes.keys()]) if (k >= a.ticksNumber && k <= b.ticksNumber) this.keyframes.delete(k);
      },
    };
  }
  getKeyframePtr(t: TickTime) {
    if (!this.keyframes.has(t.ticksNumber)) throw new Error("no keyframe there");
    const mode = this.interp.get(t.ticksNumber) ?? CONSTANTS.InterpolationMode.LINEAR;
    return { value: { value: this.keyframes.get(t.ticksNumber) }, position: t, getTemporalInterpolationMode: async () => mode };
  }
  getKeyframeListAsTickTimes() {
    return [...this.keyframes.keys()].sort((x, y) => x - y).map((k) => new TickTime(k));
  }
}

class Component {
  readonly displayName: string;
  readonly matchName: string;
  readonly params: Param[];
  readonly builtIn: boolean;
  constructor(displayName: string, matchName: string, params: Param[], builtIn: boolean = false) {
    this.displayName = displayName;
    this.matchName = matchName;
    this.params = params;
    this.builtIn = builtIn;
  }
  async getDisplayName() {
    return this.displayName;
  }
  async getMatchName() {
    return this.matchName;
  }
  getParamCount() {
    return this.params.length;
  }
  getParam(i: number) {
    const p = this.params[i];
    // a new lookup hands out a valid object again (settle)
    if (p) p.lost = false;
    return p;
  }
}

class Chain {
  private readonly state: FakeState;
  readonly components: Component[];
  /** Components still loading (a just-inserted graphic, seen live): they appear after `reads` more reads. */
  private loading: { components: Component[]; reads: number } | null = null;
  constructor(state: FakeState, components: Component[], loading?: { components: Component[]; reads: number }) {
    this.state = state;
    this.components = components;
    this.loading = loading ?? null;
  }
  getComponentCount() {
    if (this.loading && --this.loading.reads <= 0) {
      this.components.push(...this.loading.components);
      this.loading = null;
    }
    return this.components.length;
  }
  getComponentAtIndex(i: number) {
    return this.components[i];
  }
  createInsertComponentAction(c: Component, i: number): Action {
    guard(this.state, "createInsertComponentAction");
    return { apply: () => this.components.splice(i, 0, c) };
  }
  createAppendComponentAction(c: Component): Action {
    guard(this.state, "createAppendComponentAction");
    return { apply: () => this.components.push(c) };
  }
  createRemoveComponentAction(c: Component): Action {
    guard(this.state, "createRemoveComponentAction");
    return {
      apply: () => {
        if (c.builtIn) throw new Error(`${c.displayName} can't be removed`);
        this.components.splice(this.components.indexOf(c), 1);
      },
    };
  }
}

const VIDEO_EFFECTS: Array<[string, string]> = [
  ["Gaussian Blur", "AE.ADBE Gaussian Blur 2"],
  ["Lumetri Color", "AE.ADBE Lumetri"],
  ["Crop", "AE.ADBE AECrop"],
  ["Gamma Correction", "PR.ADBE Gamma Correction"],
];
const AUDIO_EFFECTS = ["Vocal Enhancer", "DeEsser", "Parametric Equalizer"];
const TRANSITIONS = ["AE.ADBE Cross Dissolve New", "AE.ADBE Dip To Black", "AE.ADBE Film Dissolve", "AE.ADBE Cross Zoom"];

function videoComponents(state: FakeState): Component[] {
  // Order, names and the unnamed placeholder parameter as seen live (26.5).
  return [
    // Blend Mode 18 is Normal; the second Blend Mode changes nothing (both seen live, 26.5).
    new Component("Opacity", "AE.ADBE Opacity", [new Param(state, "Opacity", 100), new Param(state, "Blend Mode", 18, false), new Param(state, "Blend Mode", 0, false)], true),
    new Component("Motion", "AE.ADBE Motion", [new Param(state, "Position", [0.5, 0.5]), new Param(state, "Scale", 100), new Param(state, " ", true, false), new Param(state, "Rotation", 0)], true),
  ];
}

/** Lumetri Color's parameters in their live order (26.5), shortened: headings are booleans, curves, wheels and
 * stored data have no value, and names repeat across sections (Saturation, Temperature, Sharpen). */
function lumetriParams(state: FakeState): Param[] {
  const P = (name: string, v: unknown) => new Param(state, name, v);
  return [
    P("Blob", undefined), P("", undefined), P("Basic Correction", false), P("Input LUT", 0), P("Intensity", 50), P("Color", false), P("White Balance", undefined),
    P("Temperature", 0), P("Tint", 0), P("Saturation", 100), P("Light", false), P("Exposure", 0), P("Contrast", 0), P("Highlights", 0), P("Shadows", 0),
    P("Whites", 0), P("Blacks", 0), P("Creative", false), P("Look", 0), P("Intensity", 100), P("Adjustments", false), P("Faded Film", 0), P("Sharpen", 0),
    P("Vibrance", 0), P("Saturation", 100), P("Curves", false), P("Hue vs Sat", undefined), P("HSL Secondary", false), P("Correction", false),
    P("Temperature", 0), P("Tint", 0), P("Contrast", 0), P("Sharpen", 0), P("Saturation", 100), P("Vignette", false), P("Amount", 0), P("Midpoint", 50),
    P("Roundness", 0), P("Feather", 50), P("SpeedGrade Custom", false), P("Custom Layer", true), P("unused", false), P("SemanticAutoTone Progress", -1),
    P("Auto Tone Analytics Data", undefined), P("LUTAsset", undefined),
  ];
}

function audioComponents(state: FakeState): Component[] {
  // Level is linear gain, 0.1778 = 0 dB (seen live, 26.5).
  return [new Component("Volume", "Internal Volume Stereo", [new Param(state, "Mute", false, false), new Param(state, "Level", 0.1778)], true)];
}

// ---------------------------------------------------------------- project items

export class Item {
  readonly type: number;
  readonly items: Item[] = [];
  inPoint = 0;
  outPoint: number;
  markers: Marker[] = [];
  label = 0;
  private readonly state: FakeState;
  name: string;
  readonly kind: "bin" | "root" | "clip" | "sequence";
  path: string;
  readonly duration: number;
  proxy = "";
  offline = false;
  inputLut = "";
  scaleToFrame = false;
  transcript: string | null = null;
  xmp = "<x:xmpmeta/>";
  projectMetadata = "<pm/>";
  interp = { fps: 24, par: 1, alpha: FI.ALPHACHANNEL_STRAIGHT, field: FI.FIELD_TYPE_PROGRESSIVE, ignore: false, invert: false, pulldown: false, vrLayout: 0, vrConform: 0, vrH: 0, vrV: 0 };
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
  private readonly id: string;
  constructor(state: FakeState, name: string, kind: "bin" | "root" | "clip" | "sequence", path = "", duration = 0, hasVideo = true, hasAudio = true) {
    this.state = state;
    this.name = name;
    this.kind = kind;
    this.path = path;
    this.duration = duration;
    this.hasVideo = hasVideo;
    this.hasAudio = hasAudio;
    this.id = String(state.nextId++);
    this.type = kind === "bin" ? ITEM_TYPES.TYPE_BIN : kind === "root" ? ITEM_TYPES.TYPE_ROOT : ITEM_TYPES.TYPE_CLIP;
    this.outPoint = duration;
  }
  getId() {
    return this.id;
  }
  // ClipProjectItem
  async getContentType() {
    if (this.kind === "bin" || this.kind === "root") throw new Error("not a clip");
    return this.kind === "sequence" ? CONSTANTS.ContentType.SEQUENCE : CONSTANTS.ContentType.MEDIA;
  }
  async isSequence() {
    return this.kind === "sequence";
  }
  async getMediaFilePath() {
    return this.path;
  }
  async isOffline() {
    return this.offline;
  }
  async getColorLabelIndex() {
    return this.label;
  }
  async hasProxy() {
    return !!this.proxy;
  }
  async getProxyPath() {
    return this.proxy;
  }
  async canProxy() {
    return this.kind === "clip";
  }
  async attachProxy(path: string) {
    noUndefined(arguments, "attachProxy");
    this.proxy = path;
    return true;
  }
  async canChangeMediaPath() {
    return this.kind === "clip";
  }
  async changeMediaFilePath(path: string) {
    noUndefined(arguments, "changeMediaFilePath");
    this.path = path;
    return true;
  }
  async refreshMedia() {
    return true;
  }
  async isMulticamClip() {
    return false;
  }
  async isMergedClip() {
    return false;
  }
  async getInputLUTID() {
    return this.inputLut;
  }
  async getEmbeddedLUTID() {
    return "";
  }
  async getOriginatingProjectPath() {
    return "";
  }
  async getFootageInterpretation() {
    const v = { ...this.interp };
    return {
      v,
      getFrameRate: () => v.fps,
      getPixelAspectRatio: () => v.par,
      getAlphaUsage: () => v.alpha,
      getFieldType: () => v.field,
      getIgnoreAlpha: () => v.ignore,
      getInvertAlpha: () => v.invert,
      getRemovePullDown: () => v.pulldown,
      setAlphaUsage: (x: number) => ((v.alpha = x), true),
      setFieldType: (x: number) => ((v.field = x), true),
      setIgnoreAlpha: (x: boolean) => ((v.ignore = x), true),
      setInvertAlpha: (x: boolean) => ((v.invert = x), true),
      setRemovePullDown: (x: boolean) => ((v.pulldown = x), true),
      getVrLayout: () => v.vrLayout,
      getVrConform: () => v.vrConform,
      getVrHorzView: () => v.vrH,
      getVrVertView: () => v.vrV,
      setVrLayout: (x: number) => ((v.vrLayout = x), true),
      setVrConform: (x: number) => ((v.vrConform = x), true),
      setVrHorzView: (x: number) => ((v.vrH = x), true),
      setVrVertView: (x: number) => ((v.vrV = x), true),
    };
  }
  private act(what: string, f: () => void): Action {
    guard(this.state, what);
    return { apply: f };
  }
  createSetFootageInterpretationAction(fi: { v: Item["interp"] }) {
    return this.act("createSetFootageInterpretationAction", () => (this.interp = { ...fi.v }));
  }
  createSetOverrideFrameRateAction(fps: number) {
    return this.act("createSetOverrideFrameRateAction", () => (this.interp.fps = fps));
  }
  createSetOverridePixelAspectRatioAction(n: number, d: number) {
    return this.act("createSetOverridePixelAspectRatioAction", () => (this.interp.par = n / d));
  }
  createSetScaleToFrameSizeAction() {
    return this.act("createSetScaleToFrameSizeAction", () => (this.scaleToFrame = true));
  }
  createSetInputLUTIDAction(id: string) {
    return this.act("createSetInputLUTIDAction", () => (this.inputLut = id));
  }
  createSetOfflineAction() {
    return this.act("createSetOfflineAction", () => (this.offline = true));
  }
  createClearInOutPointsAction() {
    return this.act("createClearInOutPointsAction", () => ((this.inPoint = 0), (this.outPoint = this.duration)));
  }
  createSetInPointAction(t: TickTime) {
    return this.act("createSetInPointAction", () => (this.inPoint = t.seconds));
  }
  createSetOutPointAction(t: TickTime) {
    return this.act("createSetOutPointAction", () => (this.outPoint = t.seconds));
  }
  createSubClipAction(name: string, start: TickTime, end: TickTime) {
    noUndefined(arguments, "createSubClipAction");
    return this.act("createSubClipAction", () => {
      // A subclip's media is the whole file; its in/out are the range (seen live).
      const sub = new Item(this.state, name, "clip", this.path, this.duration, this.hasVideo, this.hasAudio);
      sub.inPoint = start.seconds;
      sub.outPoint = end.seconds;
      const parentOf = (bin: Item): Item | null => (bin.items.includes(this) ? bin : bin.items.map(parentOf).find(Boolean) ?? null);
      (parentOf(this.state.root!) ?? this.state.root!).items.push(sub);
    });
  }
  async getMedia() {
    return { getDuration: () => TickTime.createWithSeconds(this.duration) };
  }
  async getInPoint() {
    return TickTime.createWithSeconds(this.inPoint);
  }
  async getOutPoint() {
    return TickTime.createWithSeconds(this.outPoint);
  }
  createSetInOutPointsAction(i: TickTime, o: TickTime): Action {
    guard(this.state, "createSetInOutPointsAction");
    return {
      apply: () => {
        this.inPoint = i.seconds;
        this.outPoint = o.seconds;
      },
    };
  }
  createSetNameAction(n: string): Action {
    guard(this.state, "createSetNameAction");
    return { apply: () => (this.name = n) };
  }
  createSetColorLabelAction(i: number): Action {
    guard(this.state, "createSetColorLabelAction");
    return { apply: () => (this.label = i) };
  }
  // FolderItem
  async getItems() {
    if (this.kind !== "bin" && this.kind !== "root") throw new Error("not a bin");
    return [...this.items];
  }
  query = "";
  createSmartBinAction(name: string, query: string): Action {
    guard(this.state, "createSmartBinAction");
    return {
      apply: () => {
        const b = new Item(this.state, name, "bin");
        b.query = query;
        this.items.push(b);
      },
    };
  }
  /** Documented as searching the project, but only checks itself (seen live, 26.5). */
  async findItemsMatchingMediaPath(text: string) {
    return this.path.includes(text) ? [this] : [];
  }
  createBinAction(name: string): Action {
    guard(this.state, "createBinAction");
    return { apply: () => this.items.push(new Item(this.state, name, "bin")) };
  }
  createMoveItemAction(item: Item, to: Item): Action {
    guard(this.state, "createMoveItemAction");
    return {
      apply: () => {
        this.items.splice(this.items.indexOf(item), 1);
        to.items.push(item);
      },
    };
  }
  createRemoveItemAction(item: Item): Action {
    guard(this.state, "createRemoveItemAction");
    return { apply: () => this.items.splice(this.items.indexOf(item), 1) };
  }
}

// ---------------------------------------------------------------- markers

let markerGuid = 1;

class Marker {
  readonly guid = new Guid("m-" + markerGuid++);
  colorIndex = 0;
  private readonly state: FakeState;
  name: string;
  type: string;
  start: number;
  duration: number;
  comments: string;
  constructor(state: FakeState, name: string, type: string, start: number, duration: number, comments: string) {
    this.state = state;
    this.name = name;
    this.type = type;
    this.start = start;
    this.duration = duration;
    this.comments = comments;
  }
  /** Set once a transaction changed this marker: Premiere hands out a new object, this one throws. */
  dead = false;
  private live(): void {
    if (this.dead) throw new Error("The script object is no longer valid.");
  }
  getName() {
    this.live();
    return this.name;
  }
  getType() {
    return this.type;
  }
  getStart() {
    return TickTime.createWithSeconds(this.start);
  }
  getDuration() {
    return TickTime.createWithSeconds(this.duration);
  }
  getComments() {
    return this.comments;
  }
  getColorIndex() {
    this.live();
    return this.colorIndex;
  }
  getUrl() {
    return this.type === "WebLink" ? "https://example.com" : "";
  }
  getTarget() {
    return this.type === "WebLink" ? "_blank" : "";
  }
  /** The fresh object Premiere returns for a changed marker: same data and guid. */
  revive(): Marker {
    const m = Object.create(Marker.prototype) as Marker;
    Object.assign(m, this, { dead: false });
    return m;
  }
  private set(what: string, f: () => void): Action {
    guard(this.state, what);
    this.live();
    return {
      apply: () => {
        f();
        this.dead = true;
      },
    };
  }
  createSetNameAction(n: string) {
    return this.set("createSetNameAction", () => (this.name = n));
  }
  createSetCommentsAction(c: string) {
    return this.set("createSetCommentsAction", () => (this.comments = c));
  }
  createSetDurationAction(t: TickTime) {
    return this.set("createSetDurationAction", () => (this.duration = t.seconds));
  }
  createSetTypeAction(t: string) {
    return this.set("createSetTypeAction", () => (this.type = t));
  }
  createSetColorByIndexAction(i: number) {
    return this.set("createSetColorByIndexAction", () => (this.colorIndex = i));
  }
}

class Markers {
  private readonly state: FakeState;
  private readonly list: Marker[];
  constructor(state: FakeState, list: Marker[]) {
    this.state = state;
    this.list = list;
  }
  getMarkers() {
    if (this.state.staleMarkers) {
      this.state.staleMarkers = false;
      throw new Error("The script object is no longer valid.");
    }
    for (const [i, m] of this.list.entries()) if (m.dead) this.list[i] = m.revive();
    return [...this.list];
  }
  createAddMarkerAction(name: string, type: string, start: TickTime, duration: TickTime, comments: string): Action {
    guard(this.state, "createAddMarkerAction");
    return { apply: () => this.list.push(new Marker(this.state, name, type, start.seconds, duration.seconds, comments)) };
  }
  createMoveMarkerAction(m: Marker, t: TickTime): Action {
    guard(this.state, "createMoveMarkerAction");
    return { apply: () => (m.start = t.seconds) };
  }
  createRemoveMarkerAction(m: Marker): Action {
    guard(this.state, "createRemoveMarkerAction");
    return { apply: () => this.list.splice(this.list.indexOf(m), 1) };
  }
}

// ---------------------------------------------------------------- timeline

export class TrackItem {
  disabled = false;
  selected = false;
  speed = 1;
  track!: Track;
  private readonly state: FakeState;
  name: string;
  start: number;
  end: number;
  inPoint: number;
  readonly item: Item | null;
  readonly chain: Chain;
  constructor(state: FakeState, name: string, start: number, end: number, inPoint: number, item: Item | null, chain: Chain) {
    this.state = state;
    this.name = name;
    this.start = start;
    this.end = end;
    this.inPoint = inPoint;
    this.item = item;
    this.chain = chain;
  }
  async getName() {
    return this.name;
  }
  async getStartTime() {
    return TickTime.createWithSeconds(this.start);
  }
  async getEndTime() {
    return TickTime.createWithSeconds(this.end);
  }
  async getInPoint() {
    if (this.state.staleRead) {
      this.state.staleRead = false;
      throw new Error("The script object is no longer valid.");
    }
    return TickTime.createWithSeconds(this.inPoint);
  }
  async getOutPoint() {
    return TickTime.createWithSeconds(this.inPoint + (this.end - this.start) * this.speed);
  }
  async getSpeed() {
    return this.speed;
  }
  async isDisabled() {
    return this.disabled;
  }
  async getIsSelected() {
    return this.selected;
  }
  async isAdjustmentLayer() {
    return false;
  }
  async isSpeedReversed() {
    return 0;
  }
  async getProjectItem() {
    if (!this.item) throw new Error("no project item");
    return this.item;
  }
  async getTrackIndex() {
    return this.track.index;
  }
  async getComponentChain() {
    return this.chain;
  }
  private act(what: string, f: () => void): Action {
    guard(this.state, what);
    return { apply: f, ...(/Transition/.test(what) ? { transition: true } : {}) } as Action;
  }
  createMoveAction(t: TickTime) {
    return this.act("createMoveAction", () => {
      this.start += t.seconds;
      this.end += t.seconds;
    });
  }
  createSetEndAction(t: TickTime) {
    return this.act("createSetEndAction", () => {
      if (t.seconds <= this.start) throw new Error("end before start");
      this.end = t.seconds;
    });
  }
  createSetInPointAction(t: TickTime) {
    // Trims the head: the start moves with the in point, the end stays (seen live, 26.5).
    return this.act("createSetInPointAction", () => {
      this.start += (t.seconds - this.inPoint) / this.speed;
      this.inPoint = t.seconds;
    });
  }
  createSetOutPointAction(t: TickTime) {
    return this.act("createSetOutPointAction", () => (this.end = this.start + (t.seconds - this.inPoint) / this.speed));
  }
  createSetNameAction(n: string) {
    return this.act("createSetNameAction", () => (this.name = n));
  }
  createSetDisabledAction(d: boolean) {
    return this.act("createSetDisabledAction", () => (this.disabled = d));
  }
  createAddVideoTransitionAction(tr: { matchName: string }, o?: AddTransitionOptions) {
    return this.act("createAddVideoTransitionAction", () => {
      const d = o?.duration?.seconds ?? 1;
      const atStart = o?.applyToStart ?? false;
      const start = atStart ? this.start : this.end - (o?.forceSingleSided ? d : d / 2);
      this.track.transitions.push(new TrackItem(this.state, tr.matchName, start, start + d, 0, null, new Chain(this.state, [])));
    });
  }
  createRemoveVideoTransitionAction(pos: number) {
    return this.act("createRemoveVideoTransitionAction", () => {
      const edge = pos === CONSTANTS.TransitionPosition.START ? this.start : this.end;
      this.track.transitions = this.track.transitions.filter((t) => !(t.start <= edge + 1 && t.end >= edge - 1));
    });
  }
}

class AddTransitionOptions {
  applyToStart = false;
  duration: TickTime | undefined;
  forceSingleSided = false;
  setApplyToStart(v: boolean) {
    this.applyToStart = v;
    return this;
  }
  setDuration(t: TickTime) {
    this.duration = t;
    return this;
  }
  setForceSingleSided(v: boolean) {
    this.forceSingleSided = v;
    return this;
  }
  setTransitionAlignment() {
    return this;
  }
}

export class Track {
  index = 0;
  kind: "V" | "A" = "V";
  items: TrackItem[] = [];
  transitions: TrackItem[] = [];
  muted = false;
  private readonly state: FakeState;
  name: string;
  constructor(state: FakeState, name: string) {
    this.state = state;
    this.name = name;
  }
  getTrackItems(type: number) {
    // Transitions come back as nulls (seen live, 26.5). Clips: returned reversed so the plugin must sort.
    if (type === CONSTANTS.TrackItemType.TRANSITION) return this.transitions.map(() => null);
    return [...this.items].reverse();
  }
  async isMuted() {
    return this.muted;
  }
  async setMute(m: boolean) {
    this.muted = m;
    return true;
  }
  createSetNameAction(n: string): Action {
    guard(this.state, "createSetNameAction");
    return { apply: () => (this.name = n) };
  }
  add(ti: TrackItem) {
    ti.track = this;
    this.items.push(ti);
  }
  /** Overwrite: what [start, end) covers goes. */
  clear(start: number, end: number) {
    const out: TrackItem[] = [];
    for (const c of this.items) {
      if (c.end <= start || c.start >= end) out.push(c);
      else if (c.start < start) {
        c.end = start;
        out.push(c);
      } else if (c.end > end) {
        c.inPoint += end - c.start;
        c.start = end;
        out.push(c);
      }
    }
    this.items = out;
  }
}

export class Sequence {
  readonly guid: Guid;
  video: Track[] = [];
  audio: Track[] = [];
  markers: Marker[] = [];
  width = 1920;
  height = 1080;
  fps = 30;
  inPoint = 0;
  outPoint = 0;
  playhead = 0;
  workArea: [number, number] = [0, 0];
  zeroPoint = 0;
  props = new Map<string, string>();
  extra = { vtime: 6, atime: 0, previewW: 1920, previewH: 1080, sampleRate: 48000, par: "1:1", field: 0, editingMode: "Custom", previewCodec: "Apple ProRes 422", previewFormat: "QuickTime", maxBitDepth: false, maxRender: false, linear: false };
  item!: Item;
  private readonly state: FakeState;
  private initialName: string;
  get name(): string {
    return this.item ? this.item.name : this.initialName;
  }
  constructor(state: FakeState, name: string) {
    this.state = state;
    this.initialName = name;
    this.guid = new Guid("seq-" + state.nextId++);
    for (let i = 0; i < 3; i++) this.track("V", i);
    for (let i = 0; i < 3; i++) this.track("A", i);
  }
  end() {
    return Math.max(0, ...[...this.video, ...this.audio].flatMap((t) => t.items.map((c) => c.end)));
  }
  async getVideoTrackCount() {
    return this.video.length;
  }
  async getAudioTrackCount() {
    return this.audio.length;
  }
  async getVideoTrack(i: number) {
    return this.video[i];
  }
  async getAudioTrack(i: number) {
    return this.audio[i];
  }
  async getEndTime() {
    return TickTime.createWithSeconds(this.end());
  }
  async getInPoint() {
    return TickTime.createWithSeconds(this.inPoint);
  }
  async getOutPoint() {
    return TickTime.createWithSeconds(this.outPoint || this.end());
  }
  async getPlayerPosition() {
    return TickTime.createWithSeconds(this.playhead);
  }
  async setPlayerPosition(t: TickTime) {
    this.playhead = t.seconds;
    return true;
  }
  async getProjectItem() {
    return this.item;
  }
  async getSettings() {
    const seq = this;
    const rect = { width: this.width, height: this.height };
    let rate = FrameRate.createWithValue(this.fps);
    const x = { ...this.extra };
    return {
      getAudioSampleRate: async () => FrameRate.createWithValue(x.sampleRate),
      setAudioSampleRate: async (r: FrameRate) => ((x.sampleRate = r.value), true),
      getAudioChannelCount: async () => 2,
      getVideoDisplayFormat: async () => ({ type: x.vtime }),
      setVideoDisplayFormat: async (td: { type: number }) => ((x.vtime = td.type), true),
      getAudioDisplayFormat: async () => ({ type: x.atime }),
      setAudioDisplayFormat: async (td: { type: number }) => ((x.atime = td.type), true),
      getPreviewFrameRect: async () => ({ width: x.previewW, height: x.previewH }),
      setPreviewFrameRect: async (r: { width: number; height: number }) => ((x.previewW = r.width), (x.previewH = r.height), true),
      getAudioChannelType: async () => CONSTANTS.AudioChannelType.STEREO,
      getVideoPixelAspectRatio: async () => x.par,
      setVideoPixelAspectRatio: async (v: string) => ((x.par = v), true),
      getVideoFieldType: async () => x.field,
      setVideoFieldType: async (v: number) => ((x.field = v), true),
      getEditingMode: async () => x.editingMode,
      setEditingMode: async (v: string) => ((x.editingMode = v), true),
      getPreviewCodec: async () => x.previewCodec,
      setPreviewCodec: async (v: string) => ((x.previewCodec = v), true),
      getPreviewFileFormat: async () => x.previewFormat,
      setPreviewFileFormat: async (v: string) => ((x.previewFormat = v), true),
      getMaximumBitDepth: async () => x.maxBitDepth,
      setMaximumBitDepth: async (v: boolean) => ((x.maxBitDepth = v), true),
      getMaxRenderQuality: async () => x.maxRender,
      setMaxRenderQuality: async (v: boolean) => ((x.maxRender = v), true),
      getCompositeInLinearColor: async () => x.linear,
      setCompositeInLinearColor: async (v: boolean) => ((x.linear = v), true),
      getVideoFrameRate: () => rate,
      setVideoFrameRate: (r: FrameRate) => ((rate = r), true),
      getVideoFrameRect: async () => ({ ...rect }),
      setVideoFrameRect: async (r: { width: number; height: number }) => (Object.assign(rect, r), true),
      apply() {
        seq.width = rect.width;
        seq.height = rect.height;
        seq.fps = rate.value;
        seq.extra = { ...x };
      },
    };
  }
  createSetSettingsAction(st: { apply(): void }): Action {
    guard(this.state, "createSetSettingsAction");
    return { apply: () => st.apply() };
  }
  createSetInPointAction(t: TickTime): Action {
    guard(this.state, "createSetInPointAction");
    return { apply: () => (this.inPoint = t.seconds) };
  }
  createSetZeroPointAction(t: TickTime): Action {
    guard(this.state, "createSetZeroPointAction");
    return { apply: () => (this.zeroPoint = t.seconds) };
  }
  async getZeroPoint() {
    return TickTime.createWithSeconds(this.zeroPoint);
  }
  async getTimebase() {
    return String(Math.round(TICKS / this.fps));
  }
  async getCaptionTrackCount() {
    return 0;
  }
  async isDoneAnalyzingForVideoEffects() {
    return true;
  }
  /** Set by the project when the sequence is made: the clone action needs it. */
  owner!: Project;
  createCloneAction(): Action {
    guard(this.state, "createCloneAction");
    return {
      apply: () => {
        const copy = this.owner.addSequence(this.name + " Copy");
        Object.assign(copy, { width: this.width, height: this.height, fps: this.fps });
        for (const k of ["V", "A"] as const) {
          (k === "V" ? this.video : this.audio).forEach((t, i) => {
            for (const c of t.items) copy.track(k, i).add(new TrackItem(this.state, c.name, c.start, c.end, c.inPoint, c.item, new Chain(this.state, [...c.chain.components])));
          });
        }
      },
    };
  }
  async createSubsequence() {
    const sub = this.owner.addSequence(this.name + " Subsequence");
    const from = this.inPoint;
    const to = this.outPoint || this.end();
    for (const t of this.video) {
      for (const c of t.items) {
        if (c.end <= from || c.start >= to) continue;
        const s0 = Math.max(c.start, from);
        sub.track("V", t.index).add(new TrackItem(this.state, c.name, s0 - from, Math.min(c.end, to) - from, c.inPoint + (s0 - c.start), c.item, new Chain(this.state, [...c.chain.components])));
      }
    }
    return sub;
  }
  async clearSelection() {
    for (const t of [...this.video, ...this.audio]) for (const c of t.items) c.selected = false;
    return true;
  }
  async getSelection() {
    const items = [...this.video, ...this.audio].flatMap((t) => t.items.filter((c) => c.selected));
    return { items, getTrackItems: async () => items };
  }
  setSelection(sel: { items: TrackItem[] }) {
    for (const t of [...this.video, ...this.audio]) for (const c of t.items) c.selected = sel.items.includes(c);
    return true;
  }
  createSetOutPointAction(t: TickTime): Action {
    guard(this.state, "createSetOutPointAction");
    return { apply: () => (this.outPoint = t.seconds) };
  }
  track(kind: "V" | "A", i: number): Track {
    const list = kind === "V" ? this.video : this.audio;
    while (list.length <= i) {
      const t = new Track(this.state, `${kind === "V" ? "Video" : "Audio"} ${list.length + 1}`);
      t.index = list.length;
      t.kind = kind;
      list.push(t);
    }
    return list[i];
  }
}

// ---------------------------------------------------------------- project

export class Project {
  readonly root: Item;
  sequences: Sequence[] = [];
  active: Sequence | null = null;
  saved: string | null = null;
  private readonly state: FakeState;
  name: string;
  path: string;
  constructor(state: FakeState, name: string, path: string) {
    this.state = state;
    this.name = name;
    this.path = path;
    this.root = new Item(state, "root", "root");
  }
  async getRootItem() {
    return this.root;
  }
  async getSequences() {
    return [...this.sequences];
  }
  async getActiveSequence() {
    return this.active;
  }
  async setActiveSequence(s: Sequence) {
    this.active = s;
    return true;
  }
  async openSequence() {
    return true;
  }
  lockedAccess(cb: () => void) {
    if (this.state.locked) throw new Error("lockedAccess is not re-entrant");
    this.state.locked = true;
    try {
      cb();
    } finally {
      this.state.locked = false;
    }
  }
  executeTransaction(cb: (ca: { addAction(a: Action): boolean }) => void, name: string) {
    let actions: Action[] = [];
    cb({ addAction: (a) => (actions.push(a), true) });
    // Several transition changes in one transaction: only the first is applied, without an error (seen live, 26.5).
    const transitions = actions.filter((x) => (x as { transition?: boolean }).transition);
    if (transitions.length > 1) actions = actions.filter((x) => !(x as { transition?: boolean }).transition || x === transitions[0]);
    try {
      for (const a of actions) a.apply();
    } catch {
      return false;
    }
    this.state.transactions.push(name);
    if (this.state.settling) this.state.stale = this.state.staleRead = this.state.staleMarkers = true;
    return true;
  }
  props = new Map<string, string>();
  closed = false;
  growingPaused = false;
  async pauseGrowing(v: boolean) {
    this.growingPaused = v;
    return true;
  }
  async getInsertionBin() {
    return this.root;
  }
  async closeSequence() {
    return true;
  }
  async getColorSettings() {
    return { getGraphicsWhiteLuminance: async () => 203 };
  }
  async close(o: { promptIfDirty?: boolean }) {
    noUndefined(arguments, "close");
    if (o.promptIfDirty !== false) throw new Error("a dialog would ask the user (promptIfDirty)");
    this.closed = true;
    return true;
  }
  async importSequences(path: string, ids?: Guid[]) {
    noUndefined(arguments, "importSequences");
    for (const id of ids ?? [new Guid("all")]) this.addSequence(`Imported ${id.toString()}`);
    return !!path;
  }
  async importAEComps(path: string, names: string[], bin?: Item) {
    noUndefined(arguments, "importAEComps");
    for (const n of names) (bin ?? this.root).items.push(new Item(this.state, n, "clip", path, 10));
    return true;
  }
  async importAllAEComps(path: string, bin?: Item) {
    noUndefined(arguments, "importAllAEComps");
    (bin ?? this.root).items.push(new Item(this.state, "Comp 1", "clip", path, 10));
    return true;
  }
  addSequence(name: string, bin?: Item): Sequence {
    const s = new Sequence(this.state, name);
    s.owner = this;
    s.item = new Item(this.state, name, "sequence");
    (bin ?? this.root).items.push(s.item);
    this.sequences.push(s);
    return s;
  }
  async createSequence(name: string) {
    return this.addSequence(name);
  }
  /** An FCP XML: a new sequence (video only) with a graphic clip per Text generator, at its frames (as Premiere 27
   * imports one, seen live: native text graphics named after the generator). */
  private importXml(p: string, bin?: Item): void {
    const xml = readFileSync(p, "utf8");
    const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    const name = unesc(/<sequence[^>]*>\s*<name>([^<]*)<\/name>/.exec(xml)?.[1] ?? "XML");
    const tb = Number(/<timebase>(\d+)<\/timebase>/.exec(xml)?.[1] ?? 30);
    const gens = [...xml.matchAll(/<generatoritem[^>]*>\s*<name>([^<]*)<\/name>[\s\S]*?<start>(\d+)<\/start><end>(\d+)<\/end>/g)];
    const end = gens.reduce((m, g) => Math.max(m, Number(g[3]) / tb), 0);
    const s = new Sequence(this.state, name);
    s.owner = this;
    s.item = new Item(this.state, name, "sequence", "", end, true, false);
    (bin ?? this.root).items.push(s.item);
    this.sequences.push(s);
    for (const g of gens) {
      const [start, stop] = [Number(g[2]) / tb, Number(g[3]) / tb];
      const graphic = new Item(this.state, unesc(g[1]), "clip", "", stop - start, true, false);
      s.track("V", 0).add(new TrackItem(this.state, graphic.name, start, stop, 0, graphic, new Chain(this.state, videoComponents(this.state))));
    }
  }
  async createSequenceWithPresetPath(name: string) {
    return this.addSequence(name);
  }
  async createSequenceFromMedia(name: string, clips: Item[], bin?: Item) {
    if (arguments.length > 2 && bin === undefined) throw new Error("Illegal Parameter type");
    const s = this.addSequence(name, bin);
    let t = 0;
    for (const c of clips) {
      placeOn(this.state, s, c, t, 0, 0);
      t += c.duration;
    }
    return s;
  }
  async deleteSequence(s: Sequence) {
    this.sequences.splice(this.sequences.indexOf(s), 1);
    const walk = (b: Item) => {
      const i = b.items.indexOf(s.item);
      if (i >= 0) b.items.splice(i, 1);
      b.items.forEach(walk);
    };
    walk(this.root);
    if (this.active === s) this.active = null;
    return true;
  }
  async importFiles(paths: string[], _ui: boolean, bin?: Item) {
    if (arguments.length > 2 && bin === undefined) throw new Error("Illegal Parameter type");
    for (const p of paths) {
      const name = p.split("/").pop()!;
      if (/\.xml$/i.test(name)) {
        this.importXml(p, bin);
        continue;
      }
      const audioOnly = /\.(wav|mp3|aif)$/i.test(name);
      const still = /\.(png|jpg|psd)$/i.test(name);
      (bin ?? this.root).items.push(new Item(this.state, name, "clip", p, still ? 5 : 10, !audioOnly, !still));
    }
    return true;
  }
  async save() {
    this.saved = this.path;
    return true;
  }
  async saveAs(p: string) {
    this.path = p;
    this.saved = p;
    return true;
  }
}

/** Puts a project item on a sequence (overwrite), as createOverwriteItemAction / createSequenceFromMedia do. */
function placeOn(state: FakeState, seq: Sequence, item: Item, time: number, vi: number, ai: number, insert = false): void {
  const len = (item.kind === "sequence" ? item.duration || 10 : item.outPoint - item.inPoint) || 5;
  const put = (kind: "V" | "A", i: number) => {
    const track = seq.track(kind, i);
    if (insert) {
      // An insert cuts the clip under the playhead and pushes everything after it right.
      for (const c of [...track.items]) {
        if (c.start < time && c.end > time) {
          track.add(new TrackItem(state, c.name, time, c.end, c.inPoint + (time - c.start), c.item, new Chain(state, [...c.chain.components])));
          c.end = time;
        }
      }
      for (const c of track.items) if (c.start >= time) (c.start += len), (c.end += len);
    }
    track.clear(time, time + len);
    track.add(new TrackItem(state, item.name, time, time + len, item.inPoint, item, new Chain(state, kind === "V" ? videoComponents(state) : audioComponents(state))));
  };
  if (item.hasVideo) put("V", vi);
  if (item.hasAudio) put("A", ai);
}

class SequenceEditor {
  private readonly state: FakeState;
  private readonly seq: Sequence;
  constructor(state: FakeState, seq: Sequence) {
    this.state = state;
    this.seq = seq;
    if (state.razor) (this as unknown as Record<string, unknown>).createRazorTrackAction = this.razor.bind(this);
  }
  createOverwriteItemAction(item: Item, t: TickTime, vi: number, ai: number): Action {
    guard(this.state, "createOverwriteItemAction");
    return { apply: () => placeOn(this.state, this.seq, item, t.seconds, vi, ai) };
  }
  createInsertProjectItemAction(item: Item, t: TickTime, vi: number, ai: number): Action {
    guard(this.state, "createInsertProjectItemAction");
    return { apply: () => placeOn(this.state, this.seq, item, t.seconds, vi, ai, true) };
  }
  createCloneTrackItemAction(ti: TrackItem, offset: TickTime, vOff: number): Action {
    guard(this.state, "createCloneTrackItemAction");
    return {
      apply: () => {
        const list = this.seq.video.includes(ti.track) ? "V" : "A";
        const idx = (list === "V" ? this.seq.video : this.seq.audio).indexOf(ti.track) + vOff;
        const track = this.seq.track(list, idx);
        const start = ti.start + offset.seconds;
        track.clear(start, start + ti.end - ti.start);
        // a copy owns its effects: the same values and keyframes, changed apart from the original (seen live)
        const copyParam = (q: Param) => Object.assign(Object.create(Object.getPrototypeOf(q)), q, { keyframes: new Map(q.keyframes), interp: new Map(q.interp), lost: false }) as Param;
        const comps = ti.chain.components.map((k) => new Component(k.displayName, k.matchName, k.params.map(copyParam), k.builtIn));
        track.add(new TrackItem(this.state, ti.name, start, start + ti.end - ti.start, ti.inPoint, ti.item, new Chain(this.state, comps)));
      },
    };
  }
  createRemoveItemsAction(sel: { items: TrackItem[] }, ripple: boolean): Action {
    guard(this.state, "createRemoveItemsAction");
    const items = [...sel.items];
    return {
      apply: () => {
        for (const ti of items) {
          const track = ti.track;
          track.items.splice(track.items.indexOf(ti), 1);
          if (ripple) for (const c of track.items) if (c.start >= ti.end) (c.start -= ti.end - ti.start), (c.end -= ti.end - ti.start);
        }
      },
    };
  }
  insertMogrtFromLibrary(lib: string, el: string, t: TickTime, vi: number) {
    guard(this.state, "insertMogrtFromLibrary");
    return this.insertMogrtFromPath(`/libraries/${lib}/${el}.mogrt`, t, vi, true);
  }
  insertMogrtFromPath(path: string, t: TickTime, vi: number, locked = false) {
    if (!locked) guard(this.state, "insertMogrtFromPath");
    const item = new Item(this.state, path.split("/").pop()!, "clip", path, 5, true, false);
    let chain: Chain;
    if (this.state.mogrtText && path.includes("/ae-templates/")) {
      // A template made in After Effects: its text is an Essential Graphics property (Premiere 27's MogrtText).
      // Modelled from Adobe's reference; not yet seen live (no such template ships with Premiere).
      const text = new MogrtText();
      text.setText("Title");
      chain = new Chain(this.state, [...videoComponents(this.state), new Component("Graphic Parameters", "AE.ADBE Capsule", [new Param(this.state, "Title Text", text)])]);
    } else {
      // A Premiere text layer, as every template shipped with Premiere is (seen live, 26.5.2 and 27.0): Vector
      // Motion first, the Text effect a moment later; its Source Text is sealed.
      const source = new Param(this.state, "Source Text", undefined, false);
      source.sealedText = true;
      const textFx = new Component("Text", "AE.ADBE Text", [source, new Param(this.state, "Position", [0.5, 0.53])]);
      chain = new Chain(this.state, [...videoComponents(this.state), new Component("Vector Motion", "AE.ADBE Graphic Group", [new Param(this.state, "Position", [0.5, 0.5])])], { components: [textFx], reads: 12 });
    }
    const ti = new TrackItem(this.state, item.name, t.seconds, t.seconds + 5, 0, item, chain);
    const track = this.seq.track("V", vi);
    track.clear(t.seconds, t.seconds + 5);
    track.add(ti);
    return [ti];
  }
  private razor(mediaType: number, index: number, t: TickTime): Action {
    guard(this.state, "createRazorTrackAction");
    return {
      apply: () => {
        const track = mediaType === CONSTANTS.MediaType.VIDEO ? this.seq.video[index] : this.seq.audio[index];
        const at = t.seconds;
        for (const c of [...track.items]) {
          if (c.start < at && c.end > at) {
            const rest = new TrackItem(this.state, c.name, at, c.end, c.inPoint + (at - c.start), c.item, new Chain(this.state, [...c.chain.components]));
            c.end = at;
            track.add(rest);
          }
        }
      },
    };
  }
}

// ---------------------------------------------------------------- the module

export function fakePremiere(opts: { razor?: boolean; ame?: boolean; mogrtText?: boolean; settling?: boolean } = {}) {
  const state: FakeState = { locked: false, transactions: [], razor: !!opts.razor, nextId: 100, mogrtText: !!opts.mogrtText, settling: !!opts.settling };
  let project: Project | null = new Project(state, "Test.prproj", "/projects/Test.prproj");
  state.root = project.root;
  const exported: string[] = [];
  const encoded: string[] = [];
  const xmp = { embedded: false, sidecar: false };
  const source: { item: Item | null; path: string; position: number; speed: number } = { item: null, path: "", position: 0, speed: 0 };
  const prefs: Record<string, string> = { autoPeak: "true", importWorkspace: "false", quickstart: "true" };
  const scratch: Record<number, string> = {};
  let ingest = false;
  const listeners = new Map<string, Array<(e?: object) => void>>();
  const panelSelection: Item[] = [];
  const scenes: Array<{ op: string; n: number }> = [];
  const transcriptOf = (item: Item) =>
    JSON.stringify({
      language: "en-us",
      speakers: [{ id: "s1", name: "Speaker 1" }],
      segments: [{ start: 0.5, duration: 1.4, language: "en-us", speaker: "s1", words: [{ text: "Hello", start: 0.5, duration: 0.4, confidence: 0.9, eos: false, tags: [], type: "word" }, { text: "there.", start: 1.0, duration: 0.9, confidence: 0.9, eos: true, tags: [], type: "word" }] }],
      item: item.name,
    });
  const cast = (x: unknown) => x;
  const premierepro = {
    Constants: CONSTANTS,
    TickTime,
    FrameRate,
    PointF,
    Color,
    // MogrtText arrived in Premiere 27.0; 26.5 has none.
    ...(opts.mogrtText ? { MogrtText } : {}),
    AddTransitionOptions,
    OpenProjectOptions: class {
      o: Record<string, boolean> = {};
      constructor() {
        for (const k of ["ShowConvertProjectDialog", "ShowLocateFileDialog", "ShowWarningDialog", "AddToMRUList"]) {
          (this as unknown as Record<string, unknown>)["set" + k] = (v: boolean) => ((this.o[k] = v), this);
        }
      }
    },
    ObjectMaskUtils: { hasObjectMask: () => false },
    CloseProjectOptions: class {
      promptIfDirty = true;
      setPromptIfDirty(v: boolean) {
        this.promptIfDirty = v;
        return this;
      }
      setShowCancelButton() {
        return this;
      }
    },
    AAFExportOptions: class {
      o: Record<string, unknown> = {};
      constructor() {
        for (const k of ["EmbedAudio", "MixdownVideo", "HandleFrames", "TrimSources", "SampleRate", "BitsPerSample", "AudioFileFormat", "RenderAudioEffects", "ExplodeToMono"]) {
          (this as unknown as Record<string, unknown>)["set" + k] = (v: unknown) => ((this.o[k] = v), this);
        }
      }
    },
    Guid: { fromString: (s: string) => new Guid(s) },
    // The ALPHACHANNEL_ / FIELD_TYPE_ constants are not there at runtime (seen live, 26.5).
    FootageInterpretation: {},
    VideoClipTrackItem: { [Symbol.hasInstance]: (x: unknown) => x instanceof TrackItem && x.track.kind === "V" },
    Transcript: {
      hasTranscript: (item: Item) => item.transcript !== null,
      querySupportedLanguages: () => [{ languageCode: "en-us", displayString: "English", locale: "en_US" }, { languageCode: "fr-fr", displayString: "French", locale: "fr_FR" }],
      isLanguagePackAvailable: (code: string) => code === "en-us",
      async transcribeClipProjectItem(item: Item, options?: { languageCode?: string }) {
        noUndefined(arguments, "transcribeClipProjectItem");
        item.transcript = transcriptOf(item);
        return !!options || true;
      },
      exportToJSON: async (item: Item) => item.transcript ?? "",
      importFromJSON: (json: string) => ({ json }),
      createImportTextSegmentsAction: (segs: { json: string }, item: Item): Action => {
        guard(state, "createImportTextSegmentsAction");
        // Accepted, but leaves no transcript at all (seen live, 26.5.2).
        return { apply: () => (item.transcript = null) };
      },
    },
    Metadata: {
      getXMPMetadata: async (item: Item) => item.xmp,
      getProjectMetadata: async (item: Item) => item.projectMetadata,
      getProjectColumnsMetadata: async () => '[{"name":"Name"}]',
      addPropertyToProjectMetadataSchema: async (name: string) => !!name,
      createSetXMPMetadataAction: (item: Item, v: string): Action => (guard(state, "createSetXMPMetadataAction"), { apply: () => (item.xmp = v) }),
      createSetProjectMetadataAction: (item: Item, v: string): Action => (guard(state, "createSetProjectMetadataAction"), { apply: () => (item.projectMetadata = v) }),
    },
    MediaManager: { purgeMediaCache: async () => true },
    C2PAService: { getManifest: (path: string) => ({ manifest: JSON.stringify({ claim_generator: "test", file: path }), manifestLocation: CONSTANTS.C2PAManifestLocation.EMBEDDED }) },
    SequenceUtils: {
      performSceneEditDetectionOnSelection: async (op: string, sel: { items: TrackItem[] }) => {
        scenes.push({ op, n: sel.items.length });
        return sel.items.length > 0;
      },
    },
    ProjectConverter: {
      exportAAF: async (_s: Sequence, path: string, o: { o: Record<string, unknown> }) => (writeFileSync(path, JSON.stringify(o.o)), true),
      exportAsFinalCutProXML: async (_s: Sequence, path: string) => (writeFileSync(path, "<xmeml/>"), true),
      exportAsOpenTimelineIO: async (_s: Sequence, path: string) => (writeFileSync(path, "{}"), true),
    },
    SourceMonitor: {
      // Opening and seeking happen after the call returns (seen live): reads lag behind for a moment.
      openProjectItem: async (item: Item) => (setTimeout(() => (source.item = item), 150), true),
      openFilePath: async (path: string) => ((source.path = path), true),
      setPosition: async (t: TickTime) => (setTimeout(() => (source.position = t.seconds), 150), true),
      play: async (speed: number) => ((source.speed = speed), true),
      closeClip: async () => ((source.item = null), true),
      closeAllClips: async () => ((source.item = null), true),
      getProjectItem: async () => source.item,
      getPosition: async () => TickTime.createWithSeconds(source.item ? source.position : -400000),
    },
    Properties: {
      getProperties: async (owner: { props: Map<string, string> }) => ({
        hasValue: (k: string) => owner.props.has(k),
        getValue: (k: string) => owner.props.get(k) ?? "",
        createSetValueAction: (k: string, v: unknown): Action => (guard(state, "createSetValueAction"), { apply: () => owner.props.set(k, String(v)) }),
        createClearValueAction: (k: string): Action => (guard(state, "createClearValueAction"), { apply: () => owner.props.delete(k) }),
      }),
    },
    AppPreference: {
      getValue: (k: string) => prefs[k],
      setValue: (k: string, v: unknown) => ((prefs[k] = String(v)), true),
    },
    ProjectSettings: {
      getScratchDiskSettings: async () => {
        const v = { ...scratch };
        return { v, getScratchDiskPath: (t: number) => v[t] ?? "same", setScratchDiskPath: (t: number, f: string) => ((v[t] = f), true) };
      },
      createSetScratchDiskSettingsAction: (_p: Project, sd: { v: Record<number, string> }): Action => (guard(state, "createSetScratchDiskSettingsAction"), { apply: () => Object.assign(scratch, sd.v) }),
      getIngestSettings: async () => {
        let on = ingest;
        return { get on() { return on; }, getIsIngestEnabled: async () => on, setIngestEnabled: async (v: boolean) => ((on = v), true) };
      },
      createSetIngestSettingsAction: (_p: Project, ing: { on: boolean }): Action => (guard(state, "createSetIngestSettingsAction"), { apply: () => (ingest = ing.on) }),
    },
    Utils: { isAEInstalled: async () => true },
    ProjectUtils: { getSelection: async () => ({ getItems: async () => [...panelSelection] }) },
    EventManager: {
      addGlobalEventListener: (name: string, h: (e?: object) => void) => listeners.set(name, [...(listeners.get(name) ?? []), h]),
      removeGlobalEventListener: (name: string, h: (e?: object) => void) => listeners.set(name, (listeners.get(name) ?? []).filter((x) => x !== h)),
      addEventListener: (_t: unknown, name: string, h: (e?: object) => void) => listeners.set(name, [...(listeners.get(name) ?? []), h]),
      removeEventListener: (_t: unknown, name: string, h: (e?: object) => void) => listeners.set(name, (listeners.get(name) ?? []).filter((x) => x !== h)),
    },
    Marker: { MARKER_TYPE_COMMENT: "Comment", MARKER_TYPE_CHAPTER: "Chapter", MARKER_TYPE_WEBLINK: "WebLink", MARKER_TYPE_FLVCUEPOINT: "FlashCuePoint" },
    Project: {
      getActiveProject: async () => project,
      createProject: async (path: string) => {
        project = new Project(state, path.split("/").pop()!, path);
        state.root = project.root;
        return project;
      },
      open: async (path: string, o?: { o: Record<string, boolean> }) => {
        if (o?.o.ShowWarningDialog !== false) throw new Error("a dialog would wait for the user");
        project ??= new Project(state, "", path);
        project.path = path;
        project.name = path.split("/").pop()!;
        return project;
      },
    },
    ProjectItem: { cast, ...ITEM_TYPES },
    ClipProjectItem: { cast },
    FolderItem: { cast },
    Markers: { getMarkers: async (owner: Sequence | Item) => new Markers(state, owner.markers) },
    SequenceEditor: { getEditor: (seq: Sequence) => new SequenceEditor(state, seq) },
    TrackItemSelection: {
      createEmptySelection(cb: (sel: { items: TrackItem[]; addItem(t: TrackItem): boolean }) => void) {
        const sel = { items: [] as TrackItem[], addItem: (t: TrackItem) => (sel.items.push(t), true) };
        cb(sel);
        return true;
      },
    },
    VideoFilterFactory: {
      getMatchNames: async () => VIDEO_EFFECTS.map((e) => e[1]),
      getDisplayNames: async () => VIDEO_EFFECTS.map((e) => e[0]),
      createComponent: async (match: string) => {
        const e = VIDEO_EFFECTS.find((x) => x[1] === match);
        if (!e) throw new Error("unknown match name " + match);
        if (match === "AE.ADBE Lumetri") return new Component(e[0], e[1], lumetriParams(state));
        return new Component(e[0], e[1], [new Param(state, "Blurriness", 0), new Param(state, "Repeat Edge Pixels", false)]);
      },
    },
    AudioFilterFactory: {
      getDisplayNames: async () => AUDIO_EFFECTS,
      createComponentByDisplayName: async (name: string) => (AUDIO_EFFECTS.includes(name) ? new Component(name, "audio " + name, [new Param(state, "Amount", 50)]) : null),
    },
    TransitionFactory: {
      getVideoTransitionMatchNames: async () => TRANSITIONS,
      createVideoTransition: (matchName: string) => ({ matchName }),
    },
    WorkAreaUtils: {
      getWorkAreaInPoint: (s: Sequence) => TickTime.createWithSeconds(s.workArea[0]),
      getWorkAreaOutPoint: (s: Sequence) => TickTime.createWithSeconds(s.workArea[1] || s.end()),
      setWorkAreaInOutPoints: (s: Sequence, i: TickTime, o: TickTime) => ((s.workArea = [i.seconds, o.seconds]), true),
    },
    Exporter: {
      exportSequenceFrame: async (_s: Sequence, _t: TickTime, file: string, dir: string, w: number, h: number) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, file), pngBytes(w, h));
        return true;
      },
    },
    EncoderManager: {
      getManager: () => ({
        isAMEInstalled: opts.ame !== false,
        exportSequence: async (_s: Sequence, type: number, out: string) => {
          exported.push(out);
          if (type === CONSTANTS.ExportType.IMMEDIATELY) writeFileSync(out, Buffer.alloc(1024, 1));
          return true;
        },
        startBatchEncode: async () => true,
        setEmbeddedXMPEnabled: async (v: boolean) => ((xmp.embedded = v), true),
        setSidecarXMPEnabled: async (v: boolean) => ((xmp.sidecar = v), true),
        encodeFile: async (path: string, out: string) => (encoded.push(`${path} -> ${out}`), true),
        encodeProjectItem: async (item: Item, out: string) => (encoded.push(`${item.name} -> ${out}`), true),
      }),
      getExportFileExtension: async (_s: Sequence, preset: string) => (/h264|264|48323634/i.test(preset) ? "mp4" : "mov"),
    },
  };
  const uxp = { host: { version: "26.5.2", name: "premierepro" } };
  const fs = {
    readdir: (p: string) => readdir(p.replace(/^file:/, "")),
    readFile: (p: string) => readFile(p.replace(/^file:/, ""), "utf8"),
  };
  /** What Premiere does when something happens: call the listeners for that event. */
  const emit = (name: string, e?: object) => (listeners.get(name) ?? []).forEach((h) => h(e));
  return { premierepro, uxp, fs, state, xmp, project: project!, exported, encoded, source, prefs, scratch, listeners, emit, panelSelection, scenes, current: () => project };
}
