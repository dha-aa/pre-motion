// Which tools tools/list shows. Every tool is registered and callable (directly, or as a batch step) whatever is
// listed; listing decides only what the client sends to the model with every request. Claude Code loads definitions
// only when a tool is used, so it's shown everything; other clients (Claude Desktop) pay for each definition on every
// request, so they're shown the core: what an edit needs. The rest are named in the instructions and listed by
// load_tools. PRE_MOTION_TOOLS=all | core overrides the choice by client. Ported from ae-motion's tool groups.

/** Listed for every client only when asked for: media management, interchange, settings, events, the escape hatch. */
export const MORE = [
  "get_item",
  "edit_media",
  "metadata",
  "new_project",
  "close_project",
  "import_from",
  "duplicate_sequence",
  "subsequence",
  "selection",
  "detect_scenes",
  "edit_keyframes",
  "encode",
  "export_timeline",
  "source_monitor",
  "properties",
  "app_settings",
  "watch_events",
  "uxp_docs",
  "run_script",
  "check_for_updates",
] as const;

const DEFERS_TOOLS = /claude[-_ ]?code/i;

export class Visibility {
  readonly mode: "all" | "core" | "auto";
  /** Tools of MORE that load_tools listed. */
  readonly shown = new Set<string>();
  /** The client's name, from the handshake. */
  clientName: () => string | undefined = () => undefined;

  constructor(mode = process.env.PRE_MOTION_TOOLS) {
    this.mode = mode === "all" || mode === "core" ? mode : "auto";
  }

  /** Whether every tool is listed for this client. */
  all(): boolean {
    return this.mode === "all" || (this.mode === "auto" && DEFERS_TOOLS.test(this.clientName() ?? ""));
  }

  hidden(): string[] {
    return this.all() ? [] : MORE.filter((t) => !this.shown.has(t));
  }

  listed(tool: string): boolean {
    if (tool === "load_tools") return this.hidden().length > 0;
    return !(MORE as readonly string[]).includes(tool) || this.all() || this.shown.has(tool);
  }

  /** The note added to the instructions while tools are hidden. */
  note(): string {
    const h = this.hidden();
    return h.length ? `\nMore tools, not listed (to keep every request small): ${h.join(", ")}. load_tools lists them; a batch step can use one directly.` : "";
  }
}
