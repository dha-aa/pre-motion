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
        "One clip's effects in order (index, name, match name) with their parameters: index, name, value (at time, default the clip's start) and keyframe times (s on the timeline) when animated. Leaves out Premiere's internal parameters (and Lumetri's curves and wheels, which have no value) unless all. For Lumetri Color, grade without settings is shorter.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "Pass effect to read one effect.",
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clip: clipId,
      effect: effectRef.optional().describe("Only this effect"),
      time: seconds.optional().describe("Read values at this timeline time"),
      all: z.boolean().default(false).describe("Every named parameter, internal ones too"),
    }),
  );

  r.bridged(
    "apply_effect",
    {
      title: "Apply effect",
      description:
        'Adds an effect to the end of clips\' effect stacks. Video: a match name or name from list_effects ("AE.ADBE Gaussian Blur 2", "Lumetri Color"); audio: the display name ("Vocal Enhancer"). Then set_param.',
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      effect: z.string().min(1),
      index: z.number().int().min(0).optional().describe("Insert at this position in the stack (default: last)"),
    }),
  );

  const n = (min: number, max: number, what?: string) => (what ? z.number().min(min).max(max).optional().describe(what) : z.number().min(min).max(max).optional());
  r.bridged(
    "grade",
    {
      title: "Grade (Lumetri Color)",
      description:
        "Sets Lumetri Color settings by name on video clips, in one undo step; a clip without a Lumetri Color gets one. Without settings it reads them. Returns each clip's settings that differ from the defaults. Match shots with measure_frames (reference): its exposure is in stops for exposure; warmer = temperature up, magenta = tint up; saturation is a ratio (x100). The same settings on several clips = a shared look.",
      destructive: false,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      clips: clipIds,
      settings: z
        .strictObject({
          exposure: n(-4, 4, "Stops"),
          contrast: n(-100, 100),
          highlights: n(-100, 100),
          shadows: n(-100, 100),
          whites: n(-100, 100),
          blacks: n(-100, 100),
          temperature: n(-100, 100, "+ warmer, - cooler"),
          tint: n(-100, 100, "+ magenta, - green"),
          saturation: n(0, 200, "100 = unchanged"),
          vibrance: n(-100, 100, "Creative: saturates the less saturated colours"),
          creative_saturation: n(0, 200, "Creative saturation, 100 = unchanged"),
          faded_film: n(0, 100, "Lifts the blacks into a haze"),
          sharpen: n(-100, 100, "Below 0 blurs strongly"),
          vignette: n(-5, 5, "- darkens the edges"),
          vignette_midpoint: n(0, 100, "default 50"),
          vignette_roundness: n(-100, 100),
          vignette_feather: n(0, 100, "default 50"),
        })
        .optional(),
      reset: z.boolean().default(false).describe("Put every setting not given back to its default"),
      lumetri: z.number().int().min(1).default(1).describe("Which Lumetri Color on the clip (1 = first); one past the last adds a new one"),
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
        "Sets an effect parameter on a clip: one value (removes its animation), or keyframes at timeline times with linear / bezier (eased) / hold interpolation. Motion Position is [x,y] normalised to the frame (0.5,0.5 = centre); Scale in %, Rotation in degrees, Opacity 0-100, Volume Level in dB; Opacity Blend Mode by name (screen, soft light, multiply, overlay, normal...). A MOGRT text parameter takes the new text. For Lumetri Color use grade.",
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
