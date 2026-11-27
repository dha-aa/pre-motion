// Sequences, tracks and markers.
import * as z from "zod/v4";
import { ALLOWED_DIRS } from "../config.ts";
import { ToolError } from "../errors.ts";
import { assertAllowed } from "../sandbox.ts";
import type { ToolRegistry } from "./registry.ts";
import { itemId, MARKER_COLORS, MARKER_TYPES, seconds, sequenceId, trackId } from "./schemas.ts";

const size = {
  width: z.number().int().min(16).max(16384).optional().describe("Frame width in px"),
  height: z.number().int().min(16).max(16384).optional().describe("Frame height in px"),
  fps: z.number().min(1).max(240).optional().describe("Frame rate, e.g. 23.976, 25, 29.97, 30, 60"),
};

/** A marker lives on a sequence (default) or on a clip's project item. */
const owner = {
  sequence_id: sequenceId.optional(),
  item_id: itemId.optional().describe("Mark a project item (a source clip) instead of a sequence"),
};

export function registerSequenceTools(r: ToolRegistry): void {
  r.bridged(
    "get_sequence",
    {
      title: "Get sequence",
      description:
        'A sequence\'s settings (size, fps, duration, in/out, work area, playhead), its tracks top to bottom with their clips (id "V1.2", name, start, end, source in/out, item_id; s) and transitions, and its markers. Defaults left out: enabled, speed 1, unselected.',
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Pass tracks, or from/to for a time range.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      tracks: z.array(trackId).optional().describe("Only these tracks"),
      from: seconds.optional().describe("Only clips ending after this time"),
      to: seconds.optional().describe("Only clips starting before this time"),
      settings: z.boolean().default(false).describe("Add the full settings (audio, pixel aspect, fields, preview, render, zero point)"),
    }),
  );

  r.bridged(
    "create_sequence",
    {
      title: "Create sequence",
      description:
        "Creates a sequence and makes it active. From item_ids: settings match the first clip and the clips are placed in order. Or from a .sqpreset (find_presets). width/height/fps override either: 1080x1920 for vertical (Reels, TikTok, Shorts), 1080x1080 or 1080x1350 for feeds.",
      destructive: false,
    },
    z.strictObject({
      name: z.string().min(1),
      item_ids: z.array(itemId).optional().describe("Clips to build it from, in order"),
      preset: z.string().min(1).optional().describe("Absolute path of a .sqpreset"),
      bin_id: itemId.optional().describe("Bin for the new sequence (with item_ids)"),
      ...size,
    }),
    (a) => {
      if (a.item_ids && a.preset) throw new ToolError("BAD_ARGS", "Pass item_ids or preset, not both.", "item_ids builds from clips; preset sets formats from a file.");
      return a.preset ? { ...a, preset: assertAllowed(a.preset, ALLOWED_DIRS) } : a;
    },
  );

  r.bridged(
    "set_sequence",
    {
      title: "Set sequence",
      description:
        "Changes a sequence: make it active (opens its timeline), rename, frame size / fps, in and out points, work area, playhead.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      activate: z.boolean().optional(),
      name: z.string().min(1).optional(),
      ...size,
      in: seconds.optional().describe("Sequence in point"),
      out: seconds.optional().describe("Sequence out point"),
      work_area: z.tuple([seconds, seconds]).optional().describe("[start, end] in s"),
      playhead: seconds.optional(),
      zero_point: z.number().optional().describe("Timecode the sequence starts at, in s (e.g. 3600 for 01:00:00:00)"),
      audio_sample_rate: z.number().int().optional().describe("e.g. 48000"),
      pixel_aspect: z.string().optional().describe('e.g. "1:1"'),
      field: z.enum(["progressive", "upper_first", "lower_first"]).optional(),
      max_bit_depth: z.boolean().optional(),
      max_render_quality: z.boolean().optional(),
      linear_color: z.boolean().optional().describe("Composite in linear color"),
      editing_mode: z.string().optional().describe("Editing mode name, as get_sequence settings shows"),
      preview_codec: z.string().optional(),
      preview_format: z.string().optional(),
      close: z.boolean().optional().describe("Close its timeline panel"),
      timecode: z.enum(["23.976", "25", "29.97", "29.97_ndf", "frames", "16mm", "35mm"]).optional().describe("Video time display"),
      audio_time: z.enum(["samples", "milliseconds"]).optional().describe("Audio time display"),
      preview_size: z.tuple([z.number().int().min(16), z.number().int().min(16)]).optional().describe("Preview file frame size [w, h]"),
    }),
  );

  r.bridged(
    "set_track",
    {
      title: "Set track",
      description: "Renames a track or mutes / unmutes it (video tracks: hides them).",
      idempotent: true,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      track: trackId,
      name: z.string().min(1).optional(),
      mute: z.boolean().optional(),
    }),
  );

  r.bridged(
    "add_marker",
    {
      title: "Add marker",
      description: "Adds a marker to a sequence or a project item, or one at each of times (same name, comment, colour; one undo step: use it for many markers, not many calls). Chapter markers become chapters in exported files.",
      destructive: false,
    },
    z.strictObject({
      ...owner,
      time: seconds.optional(),
      times: z.array(seconds).min(1).max(1000).optional().describe("One marker at each of these times, in one step"),
      name: z.string().optional(),
      comment: z.string().optional(),
      duration: z.number().min(0).default(0).describe("Seconds (0: a point marker)"),
      type: z.enum(MARKER_TYPES).default("comment"),
      color: z.enum(MARKER_COLORS).optional(),
    }),
    (a) => {
      if ((a.time === undefined) === (a.times === undefined)) throw new ToolError("BAD_ARGS", "Pass time, or times for several markers.");
      return a;
    },
  );

  r.bridged(
    "edit_marker",
    {
      title: "Edit marker",
      description: "Changes or deletes a marker of a sequence or project item, picked by its index or guid from get_sequence.",
    },
    z.strictObject({
      ...owner,
      marker: z.union([z.number().int().min(0), z.string().min(1)]).describe("Index (from 0, in time order) or guid"),
      name: z.string().optional(),
      comment: z.string().optional(),
      time: seconds.optional().describe("Move it here"),
      duration: z.number().min(0).optional(),
      type: z.enum(MARKER_TYPES).optional(),
      color: z.enum(MARKER_COLORS).optional(),
      delete: z.boolean().optional(),
    }),
  );
}
