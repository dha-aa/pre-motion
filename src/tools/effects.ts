// Effects on clips and their parameters: Motion, Opacity, Volume, any video / audio effect, MOGRT text.
import * as z from "zod/v4";
import { ToolError } from "../errors.ts";
import type { ToolRegistry } from "./registry.ts";
import { clipId, clipIds, seconds, sequenceId } from "./schemas.ts";

const value = z
  .union([z.number(), z.boolean(), z.string(), z.array(z.number()).min(2).max(4)])
  .describe("number, boolean, text, [x,y] point, or [r,g,b(,a)] colour 0-1");

const effectRef = z
  .union([z.number().int().min(0), z.string().min(1)])
  .describe('Effect index from get_clip, or its name, e.g. "Motion", "Opacity", "Volume", "Gaussian Blur"');

export function registerEffectTools(r: ToolRegistry): void {
  r.bridged(
    "list_effects",
    {
      title: "List effects",
      description: "Video effects (name and match name), audio effects, or video transitions installed in Premiere, filtered by words.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Narrow it with query.",
    },
    z.strictObject({
      kind: z.enum(["video", "audio", "transition"]).default("video"),
      query: z.string().optional().describe('Words that must all appear, e.g. "blur" or "lumetri"'),
      limit: z.number().int().min(1).max(500).default(60),
    }),
  );

  r.bridged(
    "get_clip",
    {
      title: "Get clip",
      description:
        "One clip's effects in order (index, name, match name) with every parameter: index, name, value (at time, default the clip's start) and keyframe times (s on the timeline) when animated.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Pass effect to read one effect.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId,
      effect: effectRef.optional().describe("Only this effect"),
      time: seconds.optional().describe("Read values at this timeline time"),
    }),
  );

  r.bridged(
    "apply_effect",
    {
      title: "Apply effect",
      description:
        'Adds an effect to the end of clips\' effect stacks. Video: a match name or name from list_effects ("PR.ADBE Gaussian Blur 2", "Lumetri Color"); audio: the display name ("Vocal Enhancer"). Then set_param.',
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      effect: z.string().min(1),
      index: z.number().int().min(0).optional().describe("Insert at this position in the stack (default: last)"),
    }),
  );

  r.bridged(
    "remove_effect",
    {
      title: "Remove effect",
      description: "Removes an effect from clips (Motion, Opacity, Volume and the other built-in ones can't be removed).",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      effect: effectRef,
    }),
  );

  r.bridged(
    "edit_keyframes",
    {
      title: "Edit keyframes",
      description:
        "One parameter's keyframes: list them (time, value, interpolation), delete some (times, or a from..to range, or all), or change the interpolation at given times. Times are on the timeline in s; values as get_clip shows them.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId,
      effect: effectRef,
      param: z.union([z.number().int().min(0), z.string().min(1)]),
      delete: z.union([z.array(seconds).min(1), z.literal("all")]).optional(),
      from: seconds.optional().describe("Delete keyframes from here..."),
      to: seconds.optional().describe("...to here"),
      ease: z.enum(["linear", "bezier", "hold"]).optional().describe("New interpolation at times (default: every keyframe)"),
      times: z.array(seconds).optional(),
    }),
    (a) => {
      if ((a.from === undefined) !== (a.to === undefined)) throw new ToolError("BAD_ARGS", "Pass both from and to.");
      return a;
    },
  );

  r.bridged(
    "set_param",
    {
      title: "Set parameter",
      description:
        "Sets an effect parameter on a clip: one value (removes its animation), or keyframes at timeline times with linear / bezier (eased) / hold interpolation. Motion Position is [x,y] normalised to the frame (0.5,0.5 = centre); Scale in %, Rotation in degrees, Opacity 0-100, Volume Level in dB. A MOGRT text parameter takes the new text.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId,
      effect: effectRef,
      param: z.union([z.number().int().min(0), z.string().min(1)]).describe('Parameter index or name, e.g. "Scale"'),
      value: value.optional(),
      keyframes: z
        .array(
          z.strictObject({
            time: seconds,
            value,
            ease: z.enum(["linear", "bezier", "hold"]).default("bezier"),
          }),
        )
        .min(1)
        .max(200)
        .optional()
        .describe("Replaces the parameter's keyframes"),
    }),
    (a) => {
      if ((a.value === undefined) === (a.keyframes === undefined)) throw new ToolError("BAD_ARGS", "Pass value or keyframes.", "value for a constant; keyframes to animate.");
      return a;
    },
  );
}
