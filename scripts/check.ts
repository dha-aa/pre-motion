// Checks a pre-motion install and names the step still missing. Without --premiere: the built server starts and lists
// its tools, and ffmpeg / ffprobe are found (the installer runs this, so a broken build fails the install instead of
// the first tool call). With --premiere, also the plugin: connected, and the build the server expects.
//
//   node scripts/check.ts [--premiere]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { startClient } from "./client.ts";

/** Whether a program runs (ffmpeg -version). */
function has(bin: string): boolean {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<number> {
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  let client;
  try {
    client = await startClient({ PRE_MOTION_TOOLS: "all", PRE_MOTION_CONNECT_WAIT_MS: process.argv.includes("--premiere") ? "8000" : "0" });
    console.log(`Server: starts and lists ${(await client.tools()).length} tools (v${version}).`);
  } catch (e) {
    console.error(`Server: does not start (${(e as Error).message}). Run npm install && npm run build and read its output.`);
    await client?.close();
    return 1;
  }
  const ff = has(process.env.PRE_MOTION_FFMPEG || "ffmpeg");
  const fp = has(process.env.PRE_MOTION_FFPROBE || "ffprobe");
  console.log(
    ff && fp
      ? "ffmpeg and ffprobe: found (beat_markers, reframe, export checks and delivery work)."
      : `ffmpeg${ff ? "" : " (missing)"} / ffprobe${fp ? "" : " (missing)"}: beat_markers, reframe and export checks need them. Install with brew install ffmpeg, or set PRE_MOTION_FFMPEG / PRE_MOTION_FFPROBE.`,
  );
  if (!process.argv.includes("--premiere")) {
    await client.close();
    return 0;
  }
  const r = await client.call("get_project", { depth: 0 });
  await client.close();
  const code = r.value?.error?.code;
  if (code === "BRIDGE_DOWN") {
    console.log("Premiere: the plugin is not connected. In Premiere: Settings > Plugins > Enable developer mode (restart), load the plugin (UXP Developer Tools > Add Plugin > plugin/manifest.json > Load, or install the .ccx), then Window > UXP Plugins > Pre Motion.");
    return 1;
  }
  if (r.warning) {
    console.log(`Premiere: connected, but ${r.warning}`);
    return 1;
  }
  console.log(code === "NOT_FOUND" ? "Premiere: connected (no project open)." : `Premiere ${r.value.premiere}: connected, plugin up to date, project ${r.value.name}.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main();
