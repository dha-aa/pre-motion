// Frames, exports and the script escape hatch.

commands.preview_frame = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const rate = await frameRate(seq);
  const rect = await (await seq.getSettings()).getVideoFrameRect();
  const width = a.width ?? 640;
  const height = Math.max(2, Math.round((width * rect.height) / rect.width / 2) * 2);
  const times: number[] = a.times ?? [secs(await seq.getPlayerPosition())];
  const dir = String(a.dir).replace(/[\\/]?$/, "/");
  const frames = [];
  for (const [i, t] of times.entries()) {
    const at = tickAt(t, rate);
    const file = `frame-${i + 1}.png`;
    if (!(await ppro.Exporter.exportSequenceFrame(seq, at, file, dir, width, height))) {
      fail("PR_ERROR", `Premiere did not export the frame at ${t} s.`, "Check the time is inside the sequence (get_sequence duration).");
    }
    frames.push({ time: secs(at), file });
  }
  return { sequence: seq.name, width, height, frames };
};

commands.export_sequence = async (a) => {
  const p = await activeProject();
  const seq = await findSequence(p, a.sequence_id);
  const enc = ppro.EncoderManager.getManager();
  const queue = a.mode === "queue";
  if (queue && !enc.isAMEInstalled) fail("UNSUPPORTED", "Adobe Media Encoder is not installed.", "Use mode now to render in Premiere.");
  const ext = await ppro.EncoderManager.getExportFileExtension(seq, a.preset).catch(() => "");
  const want = ext ? "." + String(ext).replace(/^\./, "") : "";
  if (want && !lower(a.output).endsWith(lower(want))) fail("BAD_ARGS", `This preset writes ${want} files; the output is ${a.output}.`, `Use an output path ending in ${want}.`);
  if (a.xmp) {
    await enc.setEmbeddedXMPEnabled(a.xmp === "embedded" || a.xmp === "both");
    await enc.setSidecarXMPEnabled(a.xmp === "sidecar" || a.xmp === "both");
  }
  const ok = await enc.exportSequence(seq, queue ? C.ExportType.QUEUE_TO_AME : C.ExportType.IMMEDIATELY, a.output, a.preset, a.range !== "in_out");
  if (!ok) fail("PR_ERROR", `Premiere did not ${queue ? "queue" : "start"} the export.`, "Check the preset (find_presets kind export) and that the output folder exists.");
  if (queue && a.start_queue && !(await enc.startBatchEncode())) fail("PR_ERROR", "The export is queued, but Media Encoder did not start encoding.", "Ask the user to press Start Queue in Media Encoder.");
  return { output: a.output, mode: a.mode ?? "now", sequence: seq.name };
};

commands.run_script = async (a) => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => (...x: unknown[]) => Promise<unknown>;
  const fn = new AsyncFunction("ppro", "uxp", "project", a.code);
  const project = await ppro.Project.getActiveProject().catch(() => null);
  const r = await fn(ppro, uxp, project);
  if (r === undefined) return { done: true };
  // Premiere objects are not JSON: keep what serialises.
  return JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
};
