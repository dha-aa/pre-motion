// review_edit: reads the timeline (get_sequence), the media paths (get_project) and each clip's effects (get_clip),
// then runs the rules in src/review.ts. No rendering, no images: a few hundred tokens per review.
import * as z from "zod/v4";
import { review, type Effect, type Issue, type SequenceData } from "../review.ts";
import type { ToolRegistry } from "./registry.ts";
import { sequenceId, trackId } from "./schemas.ts";

/** get_clip reads per clip; past this many the effect rules (scale, stills, levels) skip the rest. */
const MAX_DETAIL = 150;
/** More issues of one rule than this are shown as one, unless all. */
const GROUP_OVER = 3;

interface ProjectNode {
  id: string;
  path?: string;
  items?: ProjectNode[];
}

function flatten(items: ProjectNode[] | undefined, out = new Map<string, string>()): Map<string, string> {
  for (const it of items ?? []) {
    if (it.path) out.set(it.id, it.path);
    flatten(it.items, out);
  }
  return out;
}

/** Many issues of one rule become one, with every clip and time, so the review stays short. */
export function group(issues: Issue[]): Array<Issue & { count?: number; times?: number[] }> {
  const by = new Map<string, Issue[]>();
  for (const i of issues) by.set(i.rule, [...(by.get(i.rule) ?? []), i]);
  const out: Array<Issue & { count?: number; times?: number[] }> = [];
  for (const i of issues) {
    const same = by.get(i.rule)!;
    if (same.length <= GROUP_OVER) out.push(i);
    else if (same[0] === i) {
      out.push({
        rule: i.rule,
        severity: i.severity,
        count: same.length,
        times: same.flatMap((x) => (x.time === undefined ? [] : [x.time])),
        clips: [...new Set(same.flatMap((x) => x.clips ?? []))],
        message: `${same.length}x, first: ${i.message}`,
        fix: i.fix,
      });
    }
  }
  return out;
}

export function registerReviewTools(r: ToolRegistry): void {
  r.tool(
    "review_edit",
    {
      title: "Review edit",
      description:
        "Critiques a sequence the way a senior editor would, without rendering (cheap): black gaps and sub-frame seams, flash frames, shots too short or all the same length, jump cuts not covered by b-roll or a punch-in, cuts that change nothing, too many transitions, footage scaled past 120%, stills that never move, invisible or disabled clips, hidden tracks, music not ducked under dialogue or not faded out, boosted levels, a slow open on vertical. Each issue has the time, clips and a fix. Run it after each pass of the edit and fix every warning; notes are judgement calls.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      sequence_id: sequenceId.optional(),
      music_tracks: z.array(trackId).max(32).optional().describe("Audio tracks holding music (default: guessed from audio-only files; see assumed in the result)"),
      all: z.boolean().default(false).describe("Every issue on its own instead of grouping repeats"),
    }),
    async (a, signal) => {
      const seq = (await r.call("get_sequence", { sequence_id: a.sequence_id }, signal)) as SequenceData;
      const project = (await r.call("get_project", { depth: 20, max_items: 2000 }, signal)) as { items?: ProjectNode[] };
      const clips = seq.tracks.flatMap((t) => t.clips.filter((c) => c.enabled !== false).map((c) => c.id));
      const effects = new Map<string, Effect[]>();
      for (const id of clips.slice(0, MAX_DETAIL)) {
        const c = (await r.call("get_clip", { sequence_id: seq.id ?? a.sequence_id, clip: id }, signal)) as { effects: Effect[] };
        effects.set(id.toUpperCase(), c.effects);
      }
      const res = review({ seq, paths: flatten(project.items), effects, music: a.music_tracks });
      const issues = a.all ? res.issues : group(res.issues);
      const warnings = res.issues.filter((i) => i.severity === "warning").length;
      const notes = res.issues.length - warnings;
      return {
        sequence: seq.name,
        duration: seq.duration,
        summary: res.issues.length ? `${warnings} warning(s), ${notes} note(s)` : "No issues found.",
        ...(res.music.length || res.dialogue.length ? { assumed: { music: res.music, dialogue: res.dialogue } } : {}),
        ...(clips.length > MAX_DETAIL ? { partial: `Effects read for the first ${MAX_DETAIL} of ${clips.length} clips: scale, still and level checks skip the rest.` } : {}),
        issues,
      };
    },
  );
}
