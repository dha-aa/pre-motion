// A small MCP client over stdio for scripts that drive the built server (dist/index.js): scripts/check.ts and the
// live tests (test/live/run.ts). It talks to whichever Premiere the plugin connects from.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));

/** A tool result: value is the parsed JSON of the first text block (or the text), warning the plugin-build warning. */
export interface ToolResult {
  isError: boolean;
  value: any;
  text: string;
  images: string[];
  warning?: string;
}

export interface ScriptClient {
  call(tool: string, args?: Record<string, unknown>): Promise<ToolResult>;
  tools(): Promise<Array<{ name: string }>>;
  close(): Promise<void>;
}

export async function startClient(env: Record<string, string> = {}): Promise<ScriptClient> {
  if (!existsSync(SERVER)) throw new Error("dist/index.js is missing: run npm run build first");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("PRE_MOTION_"))) as Record<string, string>, TMPDIR: process.env.TMPDIR ?? "", ...env },
    stderr: "ignore",
  });
  const client = new Client({ name: "pre-motion-scripts", version: "1.0.0" });
  await client.connect(transport);
  return {
    async call(tool, args = {}) {
      const r = (await client.callTool({ name: tool, arguments: args }, { timeout: 30 * 60_000 })) as { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean };
      const texts = r.content.filter((c) => c.type === "text").map((c) => c.text ?? "");
      let value: any = texts[0] ?? "";
      try {
        value = JSON.parse(texts[0]);
      } catch {
        // plain text (the guide, SDK errors)
      }
      const warning = texts.slice(1).map((t) => {
        try {
          return (JSON.parse(t) as { warning?: string }).warning;
        } catch {
          return undefined;
        }
      }).find(Boolean);
      return { isError: r.isError === true, value, text: texts[0] ?? "", images: r.content.filter((c) => c.type === "image").map((c) => c.data ?? ""), ...(warning ? { warning } : {}) };
    },
    async tools() {
      return (await client.listTools()).tools;
    },
    close: () => client.close(),
  };
}
