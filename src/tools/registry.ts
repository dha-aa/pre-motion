// Registers tools with one result and error format: compact JSON text, {error:{code,message,hint}} on failure,
// every MCP annotation set, oversized results replaced by an error. Every tool's schema and handler are also kept
// by name, so batch can run them as steps and the guide's examples can be checked.
import type { McpServer } from "@modelcontextprotocol/server";
import type * as z from "zod/v4";
import type { Bridge } from "../bridge.ts";
import { CHARACTER_LIMIT, WAIT_READY } from "../config.ts";
import { ToolError, toErrorBody } from "../errors.ts";
import { Usage } from "../usage.ts";

export interface Image {
  data: string;
  mimeType: string;
}

/** A result with images: `value` becomes the text block, each image an image block after it. */
export class WithImages {
  readonly value: unknown;
  readonly images: Image[];
  constructor(value: unknown, images: Image[]) {
    this.value = value;
    this.images = images;
  }
}

/** A result sent as plain text, not JSON (the guide: JSON-encoding its JSON examples would escape every quote). */
export class PlainText {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export interface ToolMeta {
  title: string;
  description: string;
  readOnly?: boolean;
  /** Defaults to true for tools that aren't read-only. */
  destructive?: boolean;
  idempotent?: boolean;
  /** Reaches the network (uxp_docs, check_for_updates). */
  openWorld?: boolean;
  /** What to do when the result is too large. */
  tooLargeHint?: string;
  /** Longer than the default command timeout (exports). */
  timeoutMs?: number;
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface Result {
  content: Content[];
  isError?: boolean;
  [k: string]: unknown;
}

export function errorResult(e: unknown): Result {
  return { content: [{ type: "text", text: JSON.stringify({ error: toErrorBody(e) }) }], isError: true };
}

export function okResult(out: unknown, hint: string, readOnly: boolean): Result {
  if (out instanceof PlainText) return { content: [{ type: "text", text: out.text }] };
  const value = out instanceof WithImages ? out.value : out;
  let text = value === undefined ? "{}" : JSON.stringify(value);
  if (text.length > CHARACTER_LIMIT) {
    // A change that already happened must not look like a failure, or it gets retried and done twice.
    if (!readOnly) text = JSON.stringify({ done: true, note: `The command ran; its result (${text.length} characters) is too large to show.` });
    else return errorResult(new ToolError("BAD_ARGS", `Result too large (${text.length} characters, limit ${CHARACTER_LIMIT}).`, hint));
  }
  const content: Content[] = [{ type: "text", text }];
  if (out instanceof WithImages) for (const im of out.images) content.push({ type: "image", data: im.data, mimeType: im.mimeType });
  return { content };
}

export class ToolRegistry {
  readonly names: string[] = [];
  /** Every tool's input schema, by name (the guide's examples are checked against them). */
  readonly schemas = new Map<string, z.ZodObject>();
  /** Every tool's handler, by name, taking parsed arguments (batch runs its steps through these). */
  readonly runs = new Map<string, (args: unknown, signal?: AbortSignal) => Promise<unknown>>();
  /** Tools registered read-only: their plugin commands never wait for Premiere to accept changes. */
  readonly readOnly = new Set<string>();
  /** Every tool's title and description (docs/tools.md is generated from them). */
  readonly metas = new Map<string, ToolMeta>();
  private readonly server: McpServer;
  private readonly bridge: Bridge;
  /** The token meter (src/usage.ts): every result is counted; the panel shows the totals. */
  readonly usage = new Usage();

  constructor(server: McpServer, bridge: Bridge) {
    this.server = server;
    this.bridge = bridge;
    this.usage.onChange = (t) => bridge.notify?.({ type: "usage", ...t });
  }

  /** A tool with server-side logic. */
  tool<S extends z.ZodObject>(name: string, meta: ToolMeta, schema: S, run: (args: z.infer<S>, signal: AbortSignal) => Promise<unknown>): void {
    this.names.push(name);
    this.schemas.set(name, schema);
    this.metas.set(name, meta);
    if (meta.readOnly) this.readOnly.add(name);
    this.runs.set(name, (args, signal) => run(args as z.infer<S>, signal ?? new AbortController().signal));
    const readOnly = meta.readOnly === true;
    this.server.registerTool(
      name,
      {
        title: meta.title,
        description: meta.description,
        inputSchema: schema,
        annotations: {
          title: meta.title,
          readOnlyHint: readOnly,
          destructiveHint: readOnly ? false : meta.destructive !== false,
          idempotentHint: meta.idempotent === true,
          openWorldHint: meta.openWorld === true,
        },
      },
      (async (args: z.infer<S>, ctx: { mcpReq: { signal: AbortSignal } }) => {
        try {
          return this.warn(okResult(await run(args, ctx.mcpReq.signal), meta.tooLargeHint ?? "Ask for less (filters or a smaller scope).", readOnly));
        } catch (e) {
          return this.warn(errorResult(e));
        }
      }) as never,
    );
  }

  /** Adds the bridge's warning (an outdated plugin) to a result, where the model sees it. */
  private warn(r: Result): Result {
    const w = this.bridge.warning();
    if (w) r.content.push({ type: "text", text: JSON.stringify({ warning: w }) });
    this.usage.result(r.content);
    return r;
  }

  /**
   * A tool that forwards its (prepared) arguments to the plugin command of the same name; finish can add to the
   * plugin's result (it runs in batch steps too).
   */
  bridged<S extends z.ZodObject>(
    name: string,
    meta: ToolMeta,
    schema: S,
    prepare: (args: z.infer<S>) => unknown | Promise<unknown> = (a) => a,
    finish: (result: unknown) => unknown = (x) => x,
  ): void {
    const send = async (args: z.infer<S>, signal?: AbortSignal) => finish(await this.bridge.call(name, await prepare(args), { signal, timeoutMs: meta.timeoutMs, changes: WAIT_READY && !meta.readOnly }));
    this.tool(name, meta, schema, send);
  }

  /** A plugin command from a server-side tool (a craft's step): a change waits for Premiere to accept changes and is
   * patient (long retries, the longer timeout): a craft stopped halfway leaves a half-done edit. */
  call(cmd: string, args: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<unknown> {
    const changes = !this.readOnly.has(cmd);
    return this.bridge.call(cmd, args, { signal, timeoutMs, changes: WAIT_READY && changes, patient: changes });
  }
}
