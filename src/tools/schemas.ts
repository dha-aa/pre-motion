// Schemas shared by several tools.
import * as z from "zod/v4";

export const sequenceId = z.string().min(1).describe("Sequence id (default: the active sequence)");

export const itemId = z.string().min(1).describe("Project item id from get_project");

export const clipId = z
  .string()
  .regex(/^[VAva]\d+\.\d+$/, 'a clip id like "V1.2" (track V1, 2nd clip from the left)')
  .describe('Clip id from get_sequence, e.g. "V1.2"');

export const clipIds = z.array(clipId).min(1).max(200);

export const trackId = z
  .string()
  .regex(/^[VAva]\d+$/, 'a track like "V1" or "A2"')
  .describe('Track, e.g. "V1" or "A2"');

export const seconds = z.number().min(0).describe("Seconds on the sequence timeline");

export const rgb = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).describe("[r,g,b] 0-1");

export const MARKER_COLORS = ["green", "red", "magenta", "orange", "yellow", "blue", "cyan"] as const;

export const MARKER_TYPES = ["comment", "chapter", "weblink", "flvcuepoint"] as const;

/** Project panel label colours (Constants.ProjectItemColorLabel). */
export const LABELS = [
  "violet", "iris", "caribbean", "lavender", "cerulean", "forest", "rose", "mango", "purple", "blue", "teal", "magenta", "tan", "green", "brown", "yellow",
] as const;
