// The plugin's globals. Premiere's API is typed by Adobe's own declarations (@adobe/premierepro, the version
// matching the Premiere it targets); UXP is declared here, only the parts used. test/fake-ppro.ts fakes the
// Premiere calls the plugin makes.

type PPro = import("@adobe/premierepro").premierepro;
type Project = import("@adobe/premierepro").Project;
type Sequence = import("@adobe/premierepro").Sequence;
type SequenceSettings = import("@adobe/premierepro").SequenceSettings;
type VideoTrack = import("@adobe/premierepro").VideoTrack;
type AudioTrack = import("@adobe/premierepro").AudioTrack;
type VideoClipTrackItem = import("@adobe/premierepro").VideoClipTrackItem;
type AudioClipTrackItem = import("@adobe/premierepro").AudioClipTrackItem;
type ProjectItem = import("@adobe/premierepro").ProjectItem;
type ClipProjectItem = import("@adobe/premierepro").ClipProjectItem;
type FolderItem = import("@adobe/premierepro").FolderItem;
type Component = import("@adobe/premierepro").Component;
type ComponentParam = import("@adobe/premierepro").ComponentParam;
type VideoComponentChain = import("@adobe/premierepro").VideoComponentChain;
type AudioComponentChain = import("@adobe/premierepro").AudioComponentChain;
type Marker = import("@adobe/premierepro").Marker;
type Markers = import("@adobe/premierepro").Markers;
type TickTime = import("@adobe/premierepro").TickTime;
type FrameRate = import("@adobe/premierepro").FrameRate;
type Action = import("@adobe/premierepro").Action;
type Keyframe = import("@adobe/premierepro").Keyframe;
type SequenceEditor = import("@adobe/premierepro").SequenceEditor;

/** Razor actions: used by Adobe's sample panel, not yet in the 26.5 declarations; feature-detected at runtime. */
interface RazorEditor {
  createRazorTrackAction?(mediaType: unknown, trackIndex: number, time: TickTime, razorLinked: boolean, alignTo: unknown): Action;
}

declare function require(name: "premierepro"): PPro;
declare function require(name: "uxp"): UxpModule;
declare function require(name: "fs"): UxpFs;
declare function require(name: "os"): { homedir(): string; platform(): string };

interface UxpModule {
  host: { version: string; name: string };
}

interface UxpFs {
  readdir(path: string): Promise<string[]>;
  readFile(path: string, o: { encoding: "utf-8" }): Promise<string>;
}

/** Stamped by scripts/build-plugin.ts: a hash of the joined plugin code. */
declare const PLUGIN_BUILD: string;

/** Set by the test harness: lets the tests reach the plugin's internals. */
declare var __PRE_MOTION_TEST__: { [k: string]: unknown } | undefined;
