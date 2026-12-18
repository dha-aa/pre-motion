// The link to the servers: queue, connections, panel, startup. Joined last.

// ---------------------------------------------------------------- queue (Premiere runs one command at a time)

interface Job {
  ws: WebSocket;
  id: number;
  cmd: string;
  args: Args;
  /** It changes the project: it waits until Premiere accepts changes first (core.ts untilReady). */
  changes: boolean;
  /** A step of a server-side craft: every change gets the long retries (core.ts tries). */
  patient: boolean;
  cancelled: boolean;
}

const queue: Job[] = [];
/** Each server's token meter: calls and estimated tokens of their results. */
const usage = new Map<WebSocket, { calls: number; tokens: number }>();
const kilo = (n: number) => (n < 1000 ? String(n) : `${Math.round(n / 100) / 10}k`);
let running = false;
let lastCommand = "";

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  while (queue.length) {
    const j = queue.shift()!;
    if (j.cancelled) continue;
    lastCommand = j.cmd;
    render("Running " + j.cmd);
    let reply: object;
    try {
      const fn = Object.prototype.hasOwnProperty.call(commands, j.cmd) ? commands[j.cmd] : null;
      if (!fn) fail("UNSUPPORTED", `This plugin has no command ${j.cmd}.`, "The server is newer than the plugin: reload it (UXP Developer Tools > Pre Motion > Reload).");
      current = j;
      reply = { type: "result", id: j.id, result: await runCommand(fn!, j.args || {}, j.changes) };
    } catch (e) {
      reply = { type: "error", id: j.id, error: toErr(e) };
    } finally {
      current = null;
    }
    if (j.ws.readyState === 1) j.ws.send(JSON.stringify(reply));
  }
  running = false;
  render();
}

// ---------------------------------------------------------------- connections

interface Conn {
  ws: WebSocket | null;
  port: number;
  retryAt: number;
}

const conns = new Map<string, Conn>();
let bridgeDir = "";
let scanError = "";
/** A newer release the server found (~/.pre-motion/update.json, src/update.ts), shown under the status. */
let updateLine = "";

function onMessage(ws: WebSocket, text: string): void {
  let m: { type?: string; id?: number; cmd?: string; args?: Args; changes?: boolean; patient?: boolean };
  try {
    m = JSON.parse(text);
  } catch {
    return;
  }
  if (m.type === "call" && typeof m.id === "number" && typeof m.cmd === "string") {
    queue.push({ ws, id: m.id, cmd: m.cmd, args: m.args || {}, changes: m.changes === true, patient: m.patient === true, cancelled: false });
    void pump();
  } else if (m.type === "cancel") {
    // a queued job is dropped; the running one stops at its next wait or commit (core.ts, stopIfCancelled)
    for (const j of queue) if (j.ws === ws && j.id === m.id) j.cancelled = true;
    if (current && current.ws === ws && current.id === m.id) current.cancelled = true;
  } else if (m.type === "mode") {
    // patient while Premiere's Media Intelligence is on (core.ts tries)
    patient = (m as { patient?: unknown }).patient === true;
    render();
  } else if (m.type === "usage") {
    // the token meter: each server's estimate of what it sent the model
    const u = m as { calls?: number; tokens?: number };
    usage.set(ws, { calls: u.calls ?? 0, tokens: u.tokens ?? 0 });
    render();
  }
}

function connect(name: string, info: { port: number; token: string }): void {
  const c: Conn = { ws: null, port: info.port, retryAt: 0 };
  conns.set(name, c);
  const ws = new WebSocket(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`);
  c.ws = ws;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "hello", version: PLUGIN_VERSION, build: PLUGIN_BUILD, premiere: uxp.host.version }));
    render();
  };
  ws.onmessage = (ev) => onMessage(ws, String(ev.data));
  ws.onclose = () => {
    if (c.ws !== ws) return;
    c.ws = null;
    c.retryAt = Date.now() + RETRY_MS;
    for (const j of queue) if (j.ws === ws) j.cancelled = true;
    if (current && current.ws === ws) current.cancelled = true;
    render();
  };
}

async function scan(): Promise<void> {
  let names: string[] = [];
  try {
    if (!bridgeDir) bridgeDir = uos.homedir().replace(/\\/g, "/").replace(/\/$/, "") + "/.pre-motion/bridges";
    names = (await ufs.readdir("file:" + bridgeDir)).filter((n) => /^\d+\.json$/.test(n));
    scanError = "";
  } catch (e) {
    // The folder appears when the first server starts.
    scanError = /no such|not found|ENOENT|-2\b/i.test(toErr(e).message) ? "" : toErr(e).message;
  }
  try {
    const u = JSON.parse(await ufs.readFile("file:" + bridgeDir.replace(/\/bridges$/, "") + "/update.json", { encoding: "utf-8" })) as { latest?: string | null; current?: string };
    const v = (s?: string | null) => (s ?? "").split(".").map(Number);
    const [a, b] = [v(u.latest), v(u.current)];
    const newer = u.latest && u.current && (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
    updateLine = newer ? `pre-motion ${u.latest} is out: npm run update in its folder` : "";
  } catch {
    updateLine = ""; // not checked yet
  }
  for (const [name, c] of conns) {
    if (names.indexOf(name) < 0) {
      if (c.ws) c.ws.close();
      conns.delete(name);
    }
  }
  for (const name of names) {
    const c = conns.get(name);
    if (c && (c.ws || Date.now() < c.retryAt)) continue;
    try {
      const info = JSON.parse(await ufs.readFile("file:" + bridgeDir + "/" + name, { encoding: "utf-8" }));
      if (typeof info.port === "number" && typeof info.token === "string") connect(name, info);
    } catch {
      // half-written file: next scan
    }
  }
  render();
}

// ---------------------------------------------------------------- panel

function render(activity?: string): void {
  if (typeof document === "undefined") return;
  const open = Array.from(conns.values()).filter((c) => c.ws && c.ws.readyState === 1).length;
  const status = document.getElementById("status");
  const detail = document.getElementById("detail");
  if (status) {
    status.textContent = open ? `Connected to ${open} MCP server${open > 1 ? "s" : ""}` : "Waiting for an MCP server";
    status.className = open ? "ok" : "wait";
  }
  if (detail) {
    detail.textContent = scanError
      ? "Can't read " + bridgeDir + ": " + scanError
      : (activity || (lastCommand ? "Last: " + lastCommand : "v" + PLUGIN_VERSION)) + (patient ? " (patient: Media Intelligence on)" : "");
  }
  const upd = document.getElementById("update");
  if (upd) upd.textContent = updateLine;
  const meter = document.getElementById("usage");
  if (meter) {
    let calls = 0;
    let tokens = 0;
    for (const [ws, u] of usage) {
      if (ws.readyState !== 1) continue;
      calls += u.calls;
      tokens += u.tokens;
    }
    meter.textContent = calls ? `~${kilo(tokens)} tokens in ${calls} call${calls > 1 ? "s" : ""}` : "";
  }
}

if (typeof __PRE_MOTION_TEST__ !== "undefined") {
  Object.assign(__PRE_MOTION_TEST__, { commands, runCommand, toErr, scan, onMessage, setWaitScale: (k: number) => (waitScale = k), isPatient: () => patient, conns, queue, usage, setBridgeDir: (d: string) => (bridgeDir = d), version: PLUGIN_VERSION, build: PLUGIN_BUILD });
} else {
  void scan();
  setInterval(() => void scan(), SCAN_MS);
}