// createServer(bridge): one McpServer with every tool registered.
import { McpServer } from "@modelcontextprotocol/server";
import type { Bridge } from "./bridge.ts";
import { VERSION } from "./config.ts";
import { EDIT_RULES } from "./guide.ts";
import { adaptToolHandlers } from "./slim.ts";
import { registerCraftTools } from "./tools/craft.ts";
import { registerEffectTools } from "./tools/effects.ts";
import { registerManageTools } from "./tools/manage.ts";
import { registerMediaTools } from "./tools/media.ts";
import { registerMetaTools } from "./tools/meta.ts";
import { registerOutputTools } from "./tools/output.ts";
import { registerProjectTools } from "./tools/project.ts";
import { ToolRegistry } from "./tools/registry.ts";
import { registerReviewTools } from "./tools/review.ts";
import { registerSequenceTools } from "./tools/sequence.ts";
import { registerTimelineTools } from "./tools/timeline.ts";

export const SERVER_INSTRUCTIONS = `Controls a live Adobe Premiere Pro through its UXP panel (Window > UXP Plugins > Pre Motion).
First call guide (no Premiere needed): which tool does each job, with checked example calls; read an area's topic before using it. Then get_project (sequences and project items with ids) and get_sequence (tracks and clips). sequence_id defaults to the active sequence.
Ids: sequences and project items have string ids. Clips are "V1.2" = track V1, 2nd clip from the left: positions, so they change after an edit; every edit returns the changed tracks' clips, use those. Tracks are "V1", "A2" (V1 is the bottom video track).
Units: seconds on the sequence timeline (snapped to frames), source in/out in seconds from the media start, colours [r,g,b] 0-1, Motion Position [x,y] normalised to the frame, Scale %, Opacity 0-100, Volume dB.
Each change is one undo step in Premiere. Make independent calls together; put dependent steps in one batch (name a step with as, then "$name.items.0.id" uses its result).
${EDIT_RULES}
Before finishing: review_edit and fix every warning, then preview_frame at 6-9 times in one call (one tiled image): framing, text, nothing black or frozen. After an export, read its check and fix what it finds.
Errors are {error:{code,message,hint}}: follow the hint. run_script is a last resort when no tool covers it.`;

export function createServer(bridge: Bridge): { server: McpServer; tools: string[]; registry: ToolRegistry } {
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
  registerReviewTools(r);
  registerCraftTools(r);
  registerMetaTools(r);
  return { server, tools: r.names, registry: r };
}
