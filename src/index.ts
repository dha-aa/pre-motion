#!/usr/bin/env node
// Entry: start the bridge Premiere connects to, then serve MCP on stdio.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { WsBridge } from "./bridge.ts";
import { BRIDGE_DIR, BUSY_DIR, CONNECT_WAIT_MS, PATIENT_TIMEOUT_MS, PLUGIN_BUILD, PREMIERE_PREFS_CHECK, TIMEOUT_MS, VERSION } from "./config.ts";
import { mediaIntelligenceOn } from "./premiere-prefs.ts";
import { checkForUpdates } from "./update.ts";
import { createServer } from "./server.ts";

const log = (msg: string) => process.stderr.write(`[pre-motion] ${msg}\n`);

// Patient while Premiere's Media Intelligence is on (read from its preferences file, again only when it changes)
const patient = () => PREMIERE_PREFS_CHECK && mediaIntelligenceOn() === true;
const bridge = await WsBridge.start({ dir: BRIDGE_DIR, version: VERSION, build: PLUGIN_BUILD, timeoutMs: TIMEOUT_MS, patient, patientTimeoutMs: PATIENT_TIMEOUT_MS, busyDir: BUSY_DIR, connectWaitMs: CONNECT_WAIT_MS, log });
// once a day, in the background: get_project mentions a newer release, the panel shows it (src/update.ts)
void checkForUpdates();
log(`v${VERSION} waiting for Premiere on 127.0.0.1:${bridge.port} (${bridge.file})`);

const handle = serveStdio(() => createServer(bridge).server);

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await handle.close().catch(() => {});
  await bridge.close();
  process.exit(0);
}
process.stdin.on("end", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
process.on("exit", () => bridge.removeFileSync());
