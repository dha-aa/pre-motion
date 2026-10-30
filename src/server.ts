// createServer(bridge): one McpServer with every tool registered.
import { McpServer } from "@modelcontextprotocol/server";
import type { Bridge } from "./bridge.ts";
import { VERSION } from "./config.ts";
import { adaptToolHandlers } from "./slim.ts";
import { registerEffectTools } from "./tools/effects.ts";
import { registerManageTools } from "./tools/manage.ts";
import { registerMediaTools } from "./tools/media.ts";
import { registerMetaTools } from "./tools/meta.ts";
import { registerOutputTools } from "./tools/output.ts";
import { registerProjectTools } from "./tools/project.ts";
import { ToolRegistry } from "./tools/registry.ts";
import { registerSequenceTools } from "./tools/sequence.ts";
import { registerTimelineTools } from "./tools/timeline.ts";

export const SERVER_INSTRUCTIONS = `Controls a live Adobe Premiere Pro through its UXP panel (Window > UXP Plugins > Pre Motion).
Start with get_project (sequences and project items with ids), then get_sequence (tracks and clips). sequence_id defaults to the active sequence.
Ids: sequences and project items have string ids. Clips are "V1.2" = track V1, 2nd clip from the left: positions, so they change after an edit; every edit returns the changed tracks' clips, use those. Tracks are "V1", "A2" (V1 is the bottom video track).
Units: seconds on the sequence timeline (snapped to frames), source in/out in seconds from the media start, colours [r,g,b] 0-1, Motion Position [x,y] normalised to the frame, Scale %, Opacity 0-100, Volume dB.
Each change is one undo step in Premiere. Make independent calls together; put dependent steps in one batch ("$1.items.0.id" uses step 1's result).
Work like a senior editor. S = the sequence's short side.
- Format: 16:9 for screens and YouTube, 9:16 (1080x1920) for Reels/TikTok/Shorts, square or 4:5 for feeds. Vertical: main content in the middle 60% of the height, no text in the top 10% or bottom 20% (app UI).
- Cutting: open strong (social: a hook in the first 1-2 s); cut on action or the beat; shots at least about 1.5 s, longer with text; vary lengths; trim dead air and pauses (split_clip, delete_clips ripple); b-roll over jump cuts; mostly hard cuts, transitions only where the scene or time changes, 0.3-0.7 s.
- Framing: fill the frame unless letterboxing is asked; scale footage at most about 120%; for vertical from landscape, scale to fill the height with the subject centred. Holds never freeze: a slow push (Scale +3-6% over the shot) on stills and long shots.
- Text: titles 10-18% of S, captions 4.5-6% of S, 1-2 short lines timed to the speech, high contrast, in the safe area; copy text exactly as given.
- Sound: dialogue first; music under voice about -18 to -12 dB relative (Volume keyframes to duck); fade music out at the end; social delivery around -14 LUFS.
Before finishing: get_sequence to check for gaps and overlaps, then preview_frame at 6-9 times: framing, text, nothing black or frozen.
Errors are {error:{code,message,hint}}: follow the hint. run_script is a last resort when no tool covers it.`;

export function createServer(bridge: Bridge): { server: McpServer; tools: string[] } {
  const server = new McpServer({ name: "pre-motion", version: VERSION }, { instructions: SERVER_INSTRUCTIONS });
  adaptToolHandlers(server);
  const r = new ToolRegistry(server, bridge);
  registerProjectTools(r);
  registerSequenceTools(r);
  registerTimelineTools(r);
  registerEffectTools(r);
  registerMediaTools(r);
  registerManageTools(r);
  registerOutputTools(r);
  registerMetaTools(r);
  return { server, tools: r.names };
}
