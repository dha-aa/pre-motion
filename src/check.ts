// After-export checks and delivery with ffmpeg (skipped when ffmpeg isn't found). Ported from ae-motion.
//
// pre-motion can't watch or hear what Premiere exported, so the file is checked the way an editor would scrub it:
// black stretches, frozen picture, silence, loudness and true peak, and whether it runs as long as the sequence.
// deliver makes a ready-to-post H.264 / AAC MP4 at a loudness target (two-pass loudnorm) from the export.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

const run = (bin: string, args: string[], timeoutMs = 30 * 60_000, signal?: AbortSignal): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, windowsHide: true, signal }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, out: `${stdout}\n${stderr}` });
    });
  });

/** ffmpeg from PRE_MOTION_FFMPEG, PATH, or the usual install folders; null when there is none. */
export function findFfmpeg(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.PRE_MOTION_FFMPEG) return existsSync(env.PRE_MOTION_FFMPEG) ? env.PRE_MOTION_FFMPEG : null;
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const d of [...(env.PATH ?? "").split(delimiter), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
    const p = d && join(d, exe);
    if (p && existsSync(p)) return p;
  }
  return null;
}

type Span = [number, number];
const r1 = (x: number) => Math.round(x * 10) / 10;

export interface MediaCheck {
  duration: number | null;
  video: boolean;
  audio: boolean;
  /** Stretches of black picture (0.5 s or more), frozen picture (2 s) and silence (1 s), in seconds of the file. */
  black: Span[];
  frozen: Span[];
  silent: Span[];
  loudness_lufs?: number;
  true_peak_db?: number;
  /** Momentary loudness (LUFS) per second, for files up to 3 minutes: where the mix is loud, quiet or empty. */
  loudness_timeline?: number[];
  /** Plain-words findings, worst first; empty when nothing looks wrong. */
  issues: string[];
}

/** Pairs "x_start: a" / "x_end: b" lines into spans (an open span runs to the end). */
function spans(out: string, key: string, end: number | null): Span[] {
  const re = new RegExp(`${key}_(start|end):\\s*(-?[\\d.]+)`, "g");
  const res: Span[] = [];
  let open: number | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(out))) {
    const v = parseFloat(m[2]);
    if (m[1] === "start") open = v;
    else if (open !== null) {
      res.push([r1(open), r1(v)]);
      open = null;
    }
  }
  if (open !== null && end !== null) res.push([r1(open), r1(end)]);
  return res;
}

const fmt = (s: Span[]) => s.slice(0, 4).map(([a, b]) => `${a}-${b} s`).join(", ") + (s.length > 4 ? ` (+${s.length - 4} more)` : "");

/**
 * One ffmpeg pass over an exported file. expected: how long it should run (the sequence, or its in/out), to catch
 * a short or long export.
 */
export async function checkMedia(ffmpeg: string, file: string, expected?: number, signal?: AbortSignal): Promise<MediaCheck> {
  const probe = (await run(ffmpeg, ["-hide_banner", "-i", file], 60_000, signal)).out;
  const d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(probe);
  const duration = d ? +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]) : null;
  const video = /Stream #.*Video:/.test(probe) && !/Stream #.*Video:.*(attached pic)/.test(probe);
  const audio = /Stream #.*Audio:/.test(probe);
  const res: MediaCheck = { duration: duration === null ? null : r1(duration), video, audio, black: [], frozen: [], silent: [], issues: [] };
  if (!video && !audio) {
    res.issues.push("The file has no video or audio stream: not a finished export (still rendering, or failed?).");
    return res;
  }
  const args = ["-hide_banner", "-nostats", "-i", file];
  // freezedetect noise 0.0005: at 0.003 a small figure moving on a plain frame read as frozen (ae-motion)
  // blackdetect pic_th 0.999: a frame is black only when nearly every pixel is (a dark title card isn't)
  if (video) args.push("-vf", "blackdetect=d=0.5:pic_th=0.999:pix_th=0.10,freezedetect=n=0.0005:d=2");
  else args.push("-vn");
  if (audio) args.push("-af", "silencedetect=noise=-50dB:d=1,ebur128=peak=true");
  else args.push("-an");
  args.push("-f", "null", "-");
  const out = (await run(ffmpeg, args, undefined, signal)).out;
  if (video) {
    res.frozen = spans(out.replace(/lavfi\.freezedetect\./g, ""), "freeze", duration);
    for (const m of out.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g)) res.black.push([r1(+m[1]), r1(+m[2])]);
  }
  if (audio) {
    res.silent = spans(out, "silence", duration);
    const sum = out.slice(out.lastIndexOf("Summary:"));
    const i = /I:\s*(-?[\d.]+) LUFS/.exec(sum);
    const p = /Peak:\s*(-?[\d.inf]+) dBFS/.exec(sum);
    if (i) res.loudness_lufs = parseFloat(i[1]);
    if (p && p[1] !== "-inf") res.true_peak_db = parseFloat(p[1]);
    const perSecond = new Map<number, number>();
    for (const m of out.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.inf]+)/g)) {
      const s = Math.floor(parseFloat(m[1]) - 1e-6);
      const v = m[2] === "-inf" ? -70 : Math.max(-70, parseFloat(m[2]));
      perSecond.set(s, Math.max(perSecond.get(s) ?? -70, v));
    }
    if (perSecond.size && perSecond.size <= 180) res.loudness_timeline = [...perSecond.keys()].sort((a, b) => a - b).map((k) => Math.round(perSecond.get(k)!));
  }
  const total = duration ?? 0;
  const long = (s: Span[]) => s.reduce((n, [a, b]) => n + b - a, 0);
  if (expected !== undefined && duration !== null && Math.abs(duration - expected) > 0.5) {
    res.issues.push(`The file runs ${r1(duration)} s, the sequence ${r1(expected)} s: ${duration < expected ? "cut short (export range, or a failed render?)" : "longer than the sequence (export range?)"}.`);
  }
  if (res.black.length) res.issues.push(`Black picture ${fmt(res.black)}${long(res.black) > total * 0.3 ? " (a large part: a gap, a hidden track, or a failed render?)" : ""}.`);
  if (res.silent.length) res.issues.push(`Silence ${fmt(res.silent)}.`);
  if (res.frozen.length) res.issues.push(`Frozen picture ${fmt(res.frozen)} (a still held, or a render that stopped?).`);
  if (video && !audio) res.issues.push("No audio stream.");
  if (res.loudness_lufs !== undefined && res.loudness_lufs < -24) res.issues.push(`Quiet mix: ${res.loudness_lufs} LUFS (social video is about -14; deliver normalises it).`);
  if (res.true_peak_db !== undefined && res.true_peak_db > -0.1) res.issues.push(`Peaks reach ${res.true_peak_db} dBFS: likely clipping.`);
  return res;
}

/** The export made ready to post: H.264 / AAC MP4 at a loudness target (two-pass loudnorm), fast start. */
export async function deliver(ffmpeg: string, input: string, output: string, lufs = -14, signal?: AbortSignal): Promise<{ ok: boolean; message?: string }> {
  const probe = (await run(ffmpeg, ["-hide_banner", "-i", input], 60_000, signal)).out;
  const hasAudio = /Stream #.*Audio:/.test(probe);
  let af: string[] = [];
  if (hasAudio) {
    const target = `I=${lufs}:TP=-1:LRA=11`;
    const m = (await run(ffmpeg, ["-hide_banner", "-nostats", "-i", input, "-vn", "-af", `loudnorm=${target}:print_format=json`, "-f", "null", "-"], undefined, signal)).out;
    let v: Record<string, string> = {};
    try {
      v = JSON.parse(m.slice(m.lastIndexOf("{"), m.lastIndexOf("}") + 1));
    } catch {
      // single pass below
    }
    const two = v.input_i ? `:measured_I=${v.input_i}:measured_TP=${v.input_tp}:measured_LRA=${v.input_lra}:measured_thresh=${v.input_thresh}:offset=${v.target_offset}:linear=true` : "";
    af = ["-af", `loudnorm=${target}${two},aresample=48000`, "-c:a", "aac", "-b:a", "256k"];
  }
  const args = ["-hide_banner", "-y", "-i", input, "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", ...af, "-movflags", "+faststart", output];
  const r = await run(ffmpeg, args, undefined, signal);
  if (r.code !== 0 || !existsSync(output)) return { ok: false, message: r.out.trim().split("\n").slice(-3).join(" ") };
  return { ok: true };
}
