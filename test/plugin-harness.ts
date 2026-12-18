// Runs the real built plugin (plugin/js/main.js) in a vm with a fake Premiere, the way UXP would load it.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fakePremiere } from "./fake-ppro.ts";

const SRC = readFileSync(new URL("../plugin/js/main.js", import.meta.url), "utf8");

export interface PluginInternals {
  commands: Record<string, (a: Record<string, unknown>) => Promise<any>>;
  /** How the queue runs a command (retries one that went stale before changing anything). */
  runCommand(fn: (a: Record<string, unknown>) => Promise<unknown>, a: Record<string, unknown>): Promise<any>;
  toErr(e: unknown): { code: string; message: string; hint?: string };
  scan(): Promise<void>;
  conns: Map<string, { ws: WebSocket | null }>;
  queue: unknown[];
  /** Multiplies every retry wait (core.ts pause); the harness uses 0.1. */
  setWaitScale(k: number): void;
  /** The mode the server last sent ("mode" message): patient while Media Intelligence is on. */
  isPatient(): boolean;
  /** A server's message, as the plugin's WebSocket hands it over (call, cancel, usage). */
  onMessage(ws: { readyState: number; send(text: string): void }, text: string): void;
  /** The token meter each server sent (by connection). */
  usage: Map<unknown, { calls: number; tokens: number }>;
  setBridgeDir(d: string): void;
  version: string;
}

export function loadPlugin(opts: { home?: string; build?: string; razor?: boolean; ame?: boolean; mogrtText?: boolean; settling?: boolean } = {}) {
  const fake = fakePremiere({ razor: opts.razor, ame: opts.ame, mogrtText: opts.mogrtText, settling: opts.settling });
  const internals = {} as PluginInternals;
  const modules: Record<string, unknown> = {
    premierepro: fake.premierepro,
    uxp: fake.uxp,
    fs: fake.fs,
    os: { homedir: () => opts.home ?? "/nonexistent-home", platform: () => "darwin" },
  };
  const ctx = vm.createContext({
    require: (n: string) => {
      if (!(n in modules)) throw new Error("plugin required unknown module " + n);
      return modules[n];
    },
    WebSocket,
    setTimeout,
    setInterval,
    clearTimeout,
    console,
    __PRE_MOTION_TEST__: internals,
  });
  const src = opts.build ? SRC.replace(/const PLUGIN_BUILD = "[^"]*"/, `const PLUGIN_BUILD = "${opts.build}"`) : SRC;
  vm.runInContext(src, ctx, { filename: "plugin/js/main.js" });
  // the fake answers at once: retry waits (about 30 s at most in Premiere) shortened tenfold
  internals.setWaitScale(0.1);
  // Results and errors cross the wire as JSON (errors mapped by the plugin's toErr, as its queue does);
  // round-trip them so tests compare plain values, not vm-realm arrays.
  const raw = internals.commands;
  const commands: PluginInternals["commands"] = {};
  for (const k of Object.keys(raw)) {
    commands[k] = async (a) => {
      let r;
      try {
        r = await internals.runCommand(raw[k], a);
      } catch (e) {
        throw JSON.parse(JSON.stringify(internals.toErr(e)));
      }
      return JSON.parse(JSON.stringify(r));
    };
  }
  return { ...fake, plugin: { ...internals, commands } };
}
