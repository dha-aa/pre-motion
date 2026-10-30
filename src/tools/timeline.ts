// Editing the timeline: place, trim and move, duplicate, delete, split, transitions, motion graphics templates.
import * as z from "zod/v4";
import { ALLOWED_DIRS } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipId, clipIds, itemId, seconds, sequenceId, trackId } from "./schemas.ts";

const RESULT = 'Returns the changed tracks\' clips: ids are by position ("V1.2"), so read them again after an edit.';

export function registerTimelineTools(r: ToolRegistry): void {
  r.bridged(
    "place_clip",
    {
      title: "Place clip",
      description:
        `Puts a project item (clip, image, audio or sequence) on the timeline at a time: overwrite (replaces what is there) or insert (pushes later clips right). in/out take only part of the source. A track past the last one is created. ${RESULT}`,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      item_id: itemId,
      time: seconds.optional().describe("Default: the playhead"),
      video_track: trackId.default("V1").describe("Where the video goes"),
      audio_track: trackId.default("A1").describe("Where the audio goes"),
      mode: z.enum(["overwrite", "insert"]).default("overwrite"),
      in: z.number().min(0).optional().describe("Source in point, s from the media start"),
      out: z.number().min(0).optional().describe("Source out point, s from the media start"),
    }),
    (a) => {
      if (!/^v/i.test(a.video_track) || !/^a/i.test(a.audio_track)) throw new ToolError("BAD_ARGS", "video_track must be a V track and audio_track an A track.");
      if (a.in !== undefined && a.out !== undefined && a.out <= a.in) throw new ToolError("BAD_ARGS", "out must be after in.");
      return a;
    },
  );

  r.bridged(
    "set_clip",
    {
      title: "Set clip",
      description:
        `Changes clips on the timeline: move (start, or shift by), trim (end on the timeline; in/out in the source), rename, enable / disable. Several clips at once, as one undo. ${RESULT}`,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      start: seconds.optional().describe("Move so the clip starts here (one clip)"),
      shift: z.number().optional().describe("Move by this many s (negative: left)"),
      end: seconds.optional().describe("Trim the clip's end to this timeline time (one clip)"),
      in: z.number().min(0).optional().describe("Source in point, s from the media start: trims the head (the start moves, the end stays)"),
      out: z.number().min(0).optional().describe("Source out point, s from the media start: trims the tail"),
      name: z.string().min(1).optional(),
      enabled: z.boolean().optional(),
    }),
    (a) => {
      if (a.clips.length > 1 && (a.start !== undefined || a.end !== undefined)) {
        throw new ToolError("BAD_ARGS", "start and end apply to one clip.", "Use shift to move several clips together.");
      }
      if (a.start !== undefined && a.shift !== undefined) throw new ToolError("BAD_ARGS", "Pass start or shift, not both.");
      return a;
    },
  );

  r.bridged(
    "duplicate_clip",
    {
      title: "Duplicate clip",
      description: `Copies a clip (with its effects) to another time and/or track: offset in s, tracks up (+) or down (-). ${RESULT}`,
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId,
      offset: z.number().default(0).describe("Seconds later (negative: earlier)"),
      tracks: z.number().int().default(1).describe("Tracks up (+) or down (-)"),
      mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    }),
  );

  r.bridged(
    "delete_clips",
    {
      title: "Delete clips",
      description: `Removes clips from the timeline. ripple closes the gaps (later clips move left). Linked audio is not removed unless listed. ${RESULT}`,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      ripple: z.boolean().default(false),
    }),
  );

  r.bridged(
    "split_clip",
    {
      title: "Split (razor)",
      description: `Cuts tracks at a time (the razor tool), on the given tracks or all of them; linked clips are cut too. ${RESULT}`,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      time: seconds,
      tracks: z.array(trackId).optional().describe("Default: every track"),
    }),
  );

  r.bridged(
    "transition",
    {
      title: "Transition",
      description:
        "Adds or removes a video transition at the start, end or both ends of clips (between two clips it spans the cut). name: a match name or words from list_effects kind transition (default: Cross Dissolve).",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      at: z.enum(["start", "end", "both"]).default("end"),
      name: z.string().min(1).optional(),
      duration: z.number().min(0.04).max(30).default(0.5).describe("Seconds"),
      single_sided: z.boolean().default(false).describe("Keep it inside this clip, not across the cut"),
      alignment: z.number().min(0).max(1).optional().describe("Where the cut sits in the transition, 0-1 (Premiere's default 0.5: centred)"),
      remove: z.boolean().optional().describe("Remove the transition there instead"),
    }),
    (a) => {
      if (a.clips.some((c) => /^a/i.test(c))) throw new ToolError("UNSUPPORTED", "Premiere's API adds only video transitions.", "Fade audio with set_param on the clip's Volume Level keyframes.");
      return a;
    },
  );

  r.bridged(
    "insert_mogrt",
    {
      title: "Insert motion graphics template",
      description:
        "Puts a .mogrt (title, lower third; find_presets kind mogrt) on the timeline. Edit its text and options afterwards with get_clip and set_param.",
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      path: z.string().min(1).optional().describe("Absolute path of a .mogrt"),
      library: z.string().min(1).optional().describe("Or: a Creative Cloud Library name..."),
      element: z.string().min(1).optional().describe("...and the template's name in it"),
      time: seconds.optional().describe("Default: the playhead"),
      video_track: trackId.default("V2"),
      audio_track: trackId.default("A1"),
    }),
    (a) => {
      if (!a.path === !(a.library && a.element)) throw new ToolError("BAD_ARGS", "Pass path, or library and element.");
      return a.path ? { ...a, path: assertAllowed(a.path, ALLOWED_DIRS) } : a;
    },
  );
}
