# CLAUDE.md

MCP server driving a live Premiere Pro through a UXP plugin. Architecture, setup and tools: `README.md`.

**Before changing code, follow `CONTRIBUTING.md`**: strict rules, each backed by an incident, and the checklist
before a commit. The ones code can check are tests (`test/rules.test.ts`, named by rule number): when one fails, read
the rule, don't loosen the test.

## Commands

```bash
npm run build     # src/ -> dist/ (server), plugin-src/ -> plugin/js/main.js (plugin)
npm test          # build + node --test test/*.test.ts
npm run test:live # build + test/live/run.ts: every live check against real Premiere (throwaway project)
npm run typecheck
```

## Layout

- `src/index.ts` entry · `src/server.ts` `createServer(bridge)` + `SERVER_INSTRUCTIONS` · `src/config.ts` env vars ·
  `src/errors.ts` `ToolError` · `src/bridge.ts` `WsBridge` (listens, writes the bridge file, pending map, timeouts
  send `cancel`, warns when the plugin build differs from `plugin/js/build.json`) · `src/sandbox.ts` path checks ·
  `src/slim.ts` (slimmed tools/list, SDK validation errors -> BAD_ARGS) · `src/docs.ts` (UXP docs cache/search).
- `src/guide.ts` what the `guide` tool serves (`TOOL_MAP`, how-to topics with example calls, `EDIT_RULES`, shared
  with `SERVER_INSTRUCTIONS`) · `src/review.ts` `review_edit`'s rules (pure; `src/tools/review.ts` gathers the
  data) · `src/image.ts` contact sheets (PNG encode with node:zlib) · `src/craft.ts` the plans behind the editing
  tools (kept ranges, duck keys, moves, reframe, beat cuts; pure) · `src/beats.ts` beat detection (ffmpeg decode,
  band-normalised spectral flux, tempo, beat tracking) · `src/check.ts` export checks and delivery (ffmpeg;
  ported from ae-motion) · `src/visibility.ts` which tools tools/list shows (Claude Code all; other clients the
  core, the rest named in the instructions and listed by load_tools) · `src/usage.ts` the token meter (results and
  the tool list, sent to the panel as `usage` messages) · `src/premiere-prefs.ts` Premiere's preferences file
  (Media Intelligence: `scripts/media-intelligence.ts`, the installer, get_project's note) · `src/update.ts` the update
  check (GitHub tags, once a day, `~/.pre-motion/update.json`, read by get_project, check_for_updates and the panel;
  `scripts/update.ts` = `npm run update`) · `scripts/tools-doc.ts` writes `docs/tools.md` (`npm run docs`; the docs
  test fails when stale: run it after changing a tool's title or description) · `scripts/usage-report.ts` the error
  rate, times and sizes from real sessions (`npm run usage-report -- --since <release date>`; baseline before 0.9.0:
  21.2% errors, ae-motion 4.3%).
- `scripts/`: `install.sh` (build, check, package, register), `register.ts` (Claude Desktop / Claude Code),
  `check.ts [--premiere]`, `client.ts` (stdio client for scripts and the live tests), `call.ts`, `build-plugin.ts`,
  `package-plugin.ts`. `test/live/run.ts`: the live tests (`npm run test:live`).
- `src/tools/registry.ts` `ToolRegistry.bridged` / `.tool`; every tool's schema and handler are kept by name
  (`schemas`, `runs`) for `batch` and the guide test. `bridged`'s `finish` adds to the plugin's result.
  Tools by group: `project`, `sequence`, `timeline`, `effects` (grade too), `output` (measure_frames: `src/png.ts`
  decodes, `src/scopes.ts` measures), `review` (review_edit), `craft` (remove_silence, duck_music, beat_markers,
  cut_to_beat, animate, reframe: server-side, built from existing plugin commands), `meta` (guide, batch, run_script,
  uxp_docs);
  shared schemas in `schemas.ts`. MCP SDK **v2** (`@modelcontextprotocol/server`, `zod/v4`); every schema is a
  `z.strictObject` (static test).
- `plugin-src/*.ts` the plugin: script files with no imports, compiled to `build/plugin/` and joined in `MODULES`
  order (`scripts/build-plugin.ts`) into `plugin/js/main.js`. `core.ts` first (lookups, `commit`, clip ids,
  `commands` table), `bridge.ts` last. Premiere is typed by `@adobe/premierepro` (pinned to the targeted
  Premiere) through `env.d.ts`; `test/fake-ppro.ts` fakes the calls the plugin makes.
- Tests: `test/plugin.test.ts` (commands in a vm via `test/plugin-harness.ts`), `e2e.test.ts` (built server over
  stdio + real plugin over WebSocket), `static.test.ts` (versions, strict schemas, every bridged tool has a plugin
  command, refs), `guide.test.ts` (map = tools, examples pass schemas), `review.test.ts` (each rule on synthetic
  timelines), `batch.test.ts`, `image.test.ts`, `craft.test.ts` (plans; beats within a frame on synthetic tracks),
  `check.test.ts` (black / frozen / silent / loudness on files made with known faults; delivery at -14 LUFS).
  e2e's "editing crafts" test runs the craft tools on real media made by ffmpeg (skipped without it).

## Rules

- Docs: `README.md` (users), `INSTALL.md` (agents installing it), `docs/troubleshooting.md`, `docs/development.md`,
  `CONTRIBUTING.md`; `test/docs.test.ts` checks links, the README tool table and the settings table.
- Adding a tool: a schema in `src/tools/`, a command of the same name in `plugin-src/` (bridged tools), tests,
  `EXPECTED_TOOLS` in `test/e2e.test.ts`, a row in `TOOL_MAP` (`src/guide.ts`; test/guide.test.ts fails without
  it), the README table, `npm run docs` (docs/tools.md) and a CHANGELOG line. Example calls in the guide are checked against the schemas.
- Every change goes through `commit(p, name, () => actions)` (core.ts): actions are created inside
  `project.lockedAccess` (required since 26.3; the fake throws otherwise) and committed as one undo step. Reads stay
  outside. Only `delete_clips` and `insert_mogrt` call `lockedAccess` themselves (callback-scoped selection, no
  transaction).
- Rebuilding a take (remove_silence, cut_to_beat): delete without ripple, then place_clip source ranges one after
  another from where the last really ended (frame-exact), then set_clip shift to close the gap. Ripple delete and
  insert edits are not checked live: don't build on them yet.
- Clip ids are positions ("V1.2"), recomputed on every call; edits take a `snapshot(seq, tracks)` (spans) before
  changing anything and return `changed(seq, tracks, extra, before, touched)`: only the clips whose span is new or
  that were touched, `moved` (ids that shifted) and `count` (whole tracks cost 2-3.5k characters a result; ae-motion's
  edits ~50). Never cache track items across calls.
- Times: the timeline in seconds, snapped with `tickAt(s, rate)`; source in/out unsnapped. Effect parameter times
  go through `paramTime` / `timelineTime` (effects.ts).
- Constants by name through `constant(group, name)`, never numbers.
- Plugin errors are `fail(code, message, hint)`; path arguments are checked on the server (`assertAllowed`).
- The plugin sends Premiere one request at a time (`inOrder`, core.ts; no `Promise.all`, static test): Premiere 27
  crashed under heavy scripting with many requests in flight (see below).
- After changing plugin-src/: `npm run test:live` (needs Premiere, the panel open, ffmpeg; macOS for speech).
- Results leave out defaults; destructive results say what went.
- One version in `package.json`, `plugin/manifest.json` and `PLUGIN_VERSION` (static test).
- When real Premiere behaves differently from `test/fake-ppro.ts`, fix the fake first, then the code; check a fix
  with a mutation (the test must fail without it). A green `npm test` does not prove it works in Premiere.

## Premiere quirks (found live, Premiere 26.5.2)

- Video clips' effects are Opacity (index 0), then Motion (1); graphics add Vector Motion and Text. Audio: Volume
  ("Internal Volume Stereo": Mute, Level), Channel Volume.
- Audio levels are linear gain, 0.1778 = 0 dB: dB = 20 log10(v) + 15 (`isLevel`/`toDb`/`fromDb`, effects.ts).
- Many parameters have blank names (spacers, 32 channel slots): get_clip leaves them out, keeping indexes.
- Motion Position and Anchor Point are normalised to the frame ([0.5,0.5] = centre); Color takes 0-1.
- A graphic's Source Text has no value through `getValueAtTime`.
- `ProjectItem.type`: CLIP 1, BIN 2, ROOT 3 (sequences are CLIP; `isSequence` tells them apart).
- `getTrackItems(CLIP)` returns clips in time order.
- No razor: `SequenceEditor` has createAddItemAction, createAddItemsAction (undocumented), createRemoveItemsAction,
  createInsertProjectItemAction, createOverwriteItemAction, createCloneTrackItemAction, insertMogrt*. split_clip
  clones each crossing clip after the end of everything, trims the original's tail and the clone's head, and moves
  the clone into the gap (`splitByCloning`, checked live 27.0: frame-exact, the copy keeps effects and keyframes at
  the same timeline times; cloning a video clip doesn't clone its audio, so each clip is cloned itself).
- Exporter.exportSequenceFrame works with a folder path ending in "/" (preview_frame verified).

- An object a transaction changed (marker, item, parameter, clip) is invalid afterwards ("The script object is no
  longer valid"), and right after a transaction even fresh reads can fail briefly: look objects up again after each
  commit, and read through `settled()` (core.ts), which retries.
- Only ONE transition change per transaction is applied (the rest silently dropped): `transition` commits each alone.
- Source in/out set from seconds land a fraction of a frame off, leaving sub-frame gaps (black frames, transitions
  that fade to black) and overlaps (transitions silently refused): `set_clip` moves them by whole frames in ticks.
- `AddTransitionOptions.transitionAlignment` defaults to 0.5 (centred); 0, 1, 2 rendered the same at a gap.
- The third-party "Impact" transitions rendered black frames at cuts; Premiere's own Cross Dissolve is reliable.
- A dip to black on an upper track (a graphic) blacks out the whole frame: fade the graphic's Opacity instead.
- Premiere rejects an explicit `undefined` argument ("Illegal Parameter type"): leave optional ones out.
- Unset sequence in/out read as -400000 s.
- `createMoveAction` is a relative shift; `createSetEndAction` trims the tail; a clip's `createSetInPointAction`
  trims the head (start moves, end stays). Effect keyframe times are media time (clip in + time into the clip).
- `exportSequence` IMMEDIATELY renders and writes the file (16 s 720x1280 in a few seconds).
- Many stock .mogrt files expose no text parameter (placeholder text can't be changed through the API).

## 0.2 tools, live (26.5.2)

Read-only checks passed: get_item, transcribe languages / get, metadata columns / XMP / c2pa (reads Google's
generative-AI manifest), selection, app_settings, get_sequence settings, edit_keyframes listing, properties get,
watch_events. Found and fixed:
- `findItemsMatchingMediaPath` only checks the item it is called on (the docs say the project): get_project
  media_path walks the bins itself.
- `FootageInterpretation.ALPHACHANNEL_*` / `FIELD_TYPE_*` don't exist at runtime: interpretation uses Premiere's
  numeric codes (alpha_usage, field_type) as read; ignore / invert alpha are booleans.
- No LUT reads as the all-zero GUID; an item's unset in/out read as -400000 s (both hidden).
- The video time display type doesn't match `VideoDisplayFormatType`: get_sequence shows the raw code.

Write checks passed in a throwaway project: edit_media (subclip, fps, in/out, relink, offline, refresh),
transcribe (Speech to Text in ~2 s, word timings on the timeline), duplicate_sequence, subsequence, selection
select / clear, edit_keyframes (delete one, hold, range), export_timeline (FCP XML, OTIO, AAF), properties set /
clear, metadata add_field, import_from sequences, encode (queued, not started), detect_scenes (cut at the real
shot change), new_project, close_project discard. Found and fixed:
- The Source Monitor opens and seeks after its calls return: source_monitor polls until the reads settle.
- createSubsequence uses the sequence's in/out: subsequence puts the old in/out back afterwards.
- A subclip's media duration is the whole file; its length is its in..out.
- Scene Edit Detection finds nothing in one continuous shot (correct, not a bug); offline clips are skipped.

Also passed live (0.2.1 checks): metadata set_xmp / set_project round trips, purge_cache, app_settings one
scratch disk, encode with the queue started (AME wrote the file), the close_project path guard.
- Transcript import is broken in 26.5.2: createImportTextSegmentsAction commits, then the item has no transcript
  at all (both importFromJSON routes, even right after Speech to Text made one). transcribe import reports it.
- Speech to Text on a clip without speech gives an empty transcript, language "und-zz".
- insertMogrtFromLibrary with unknown names throws "Invalid parameter.".
- A blocking watch_events holds the plugin queue, so commands sent meanwhile run after it: start / read instead.

Not yet run live: insert_mogrt from a real library, watch_events start / read with real render events.

## Colour (0.3, live 26.5.2)

- Opacity has two "Blend Mode" parameters: the first is real (18 = normal), the second changes nothing. The codes
  are the mode names in alphabetical order, then subtract (25) and divide (26): screen 22, soft light 23, multiply
  17, overlay 19, linear dodge (add) 14. 22 of the 27 were checked by rendering against their formula; color,
  dissolve, hue, luminosity and saturation are placed by the alphabetical order (at 100% opacity they can't be
  told apart from their neighbours that way).
- Several Lumetri parameters set in one transaction all apply (one undo step); `grade` relies on it.
- Lumetri repeats names (Saturation in Basic Correction, Creative and HSL; Temperature, Contrast, Sharpen twice):
  `grade` finds each after its section heading. Two Lumetri instances with the same values can render differently
  (hidden state, e.g. SemanticAutoTone Progress): measure, don't assume.
- Creative Sharpen below 0 blurs the whole frame heavily. The Gaussian Blur match name is `AE.ADBE Gaussian Blur 2`.
- `duplicate_clip` works live: the copy keeps its effects; video only.
- preview_frame PNGs are 8-bit RGBA with a cICP chunk; measure_frames decodes them on the server.

## Captions and graphic text (0.4, live 26.5.2)

- No script can create captions: CaptionTrack is read-only (getTrackItems, name, mute), no editor action makes
  caption items or tracks, and no undocumented method exists. An imported .srt becomes a clip item (in/out
  -400000); createOverwriteItemAction / createInsertProjectItemAction with it commit and place nothing, and with an
  in/out set throw "Invalid parameter.". So `captions` writes the file and the user drags it in.
  Also tried: createAddItemAction / createAddItemsAction (undocumented; length 0; createAddItemAction wants 7+
  arguments, a number or flag 5th: "Not Enough Parameters" / "Illegal Parameter type"), createSequenceFromMedia
  with the SRT (a sequence with no caption track), Transcript / TextSegments (no caption methods). Adobe's forums
  (2026) agree: UXP can import an SRT, nothing more.
- Caption items CAN be removed: CaptionTrack.getTrackItems(CLIP) into a TrackItemSelection, then
  createRemoveItemsAction(sel, false, MediaType.ANY) removes them (the empty track stays). Create no, delete yes.
- A graphic's Source Text (AE.ADBE Text) can't be read or written before 27.0: getStartValue is null,
  getValueAtTime throws, getKeyframePtr and createKeyframe(string) throw "Illegal Parameter type". MogrtText (27.0)
  is absent from `ppro`. The stock Captions and Subtitles .mogrt files do have a Text effect (and a Shape) once
  loaded: just as unsettable.
- insertMogrtFromPath returns before the graphic loads: Vector Motion first (briefly without parameters), the
  Text effect about a second later. `insert_mogrt` waits for it (`graphicsLoaded`, timeline.ts).

## Premiere 27.0 (live, 27.0.0)

Everything above was found on 26.5.2. Checked again on 27.0.0: connect, new project, import (a still's media
duration reads 43200 s; its clip 5 s), create_sequence, place_clip with ranges, set_clip, set_param (values and
keyframes, Volume on a mono file is "Internal Volume Mono"), batch, review_edit, preview_frame, find_presets,
insert_mogrt, uxp_docs.
- Right after a transaction, a freshly looked-up parameter can still be "no longer valid" when the next commit
  builds its actions (set_param's keyframes landed, its interpolation commit failed). That object STAYS invalid:
  rebuilding from it failed for 8 s straight in real use (set_param keyframes failed 91 of 201 calls, place_clip
  with a range 13 of 27). So `commit(p, name, make, refresh)` looks the objects up again before each retry; pass
  `refresh` whenever make() uses a clip, component, parameter or marker read before the commit. Without it commit
  gives up after two quick tries and `runCommand` reruns the command if nothing was committed yet (the fake:
  `settling`; a refused Param stays refused until `getParam` again).
- The same at the start of a command sent straight after another one (set_param right after remove_silence's
  place_clip): its first read of the clip throws. `runCommand` (core.ts, used by the queue and the test harness)
  runs a command again when it failed that way before committing anything (`commits` counts transactions); an error
  after some of its changes says so. Server tools that edit in several calls (remove_silence, cut_to_beat) say what
  was already done when a later step fails (`steps`, tools/craft.ts).
- Keyframes can't be set in one transaction (checked live, 27.0): with setTimeVarying(true) + add keyframes +
  interpolation in one, the interpolation was dropped; with setTimeVarying(false, true) + add, the new keyframes
  were dropped. set_param keeps its three commits.
- The server cancels a call when its timeout passes; the plugin stops a running command at its next wait or commit
  (`current`, `pause`, core.ts). Before that a stuck command held the queue and every later call timed out too
  (runs of 11 timeouts in real use).
- Dozens of add_marker calls in a few seconds jam marker creation: every createAddMarkerAction then throws "no
  longer valid", on any sequence or clip, for tens of seconds (other edits, and editing markers, still work); it
  clears by itself. 30 markers in ONE transaction all apply. So add_marker takes `times` (one transaction, one
  listing) and beat_markers uses it; when markers fail anyway beat_markers still returns the times.
- More generally, at times Premiere refuses new actions of several kinds (markers, overwrite, item in/out) for
  seconds to a minute; clip and parameter actions kept working. No trigger found (not a count: 80 adds in a row
  were fine later). Measured (place_clip with a range, repeated): ~10 ms a call normally, refusals of 8-30 s now and
  then, then all works again; the same run of the live suite passed one time and failed the next on it. Retries
  back off over ~30 s (commit with refresh, settled) and ~16 s (a whole command, `runCommand`); tests scale waits
  by 0.1 (`setWaitScale`).
- Premiere 27.0.0 crashed again in the live suite (2026-12-18, after the stale-object fixes, before edits listed
  clips briefly): in its event queue, making a component's script object for a clip (dvascripting
  ScriptObject::InitializePendingAdapter > DoAddComponent > GetScriptComponentDefinition). The plugin listens to no
  events then. Fewer requests a call is the only lever found; the next runs did not crash.
- Premiere 27.0.0 CRASHED once during the live suite (EXC_BAD_ACCESS, Abort trap): an invalid access in its
  scripting layer while handing a finished request's result to the plugin (dvascripting
  AsyncScriptTaskQueue::ProcessPromiseQueue > ConvertNativeValueToNAPIValue > napi_wrap). A Premiere bug, likely the
  hard form of the "no longer valid" spells. The plugin used to fire many reads at once (get_sequence: ~9 per clip,
  all clips together); it now sends one at a time. Since then: 5 full live suites in a row, no crash.
- Premiere reports resolved paths (/private/var/... for the macOS temp folder /var/...): close_project compares
  paths with symlinks resolved (`samePath`).
- OTHER UXP PLUGINS edit the same timeline: the user's Auto Ripple Magnetic (com.dhananjay.autoripple, installed in
  UXP/Plugins/External) polls V1 every 180 ms and ripples gaps in its own transactions, on by default while its panel
  is loaded. That invalidates pre-motion's objects and moves clips mid-edit (2026-12-18: suspected, not yet confirmed
  by a run without it). Check for it before the live suite. While a call runs the server keeps
  `~/.pre-motion/busy/<pid>.json` (WsBridge markBusy / markIdle) for such plugins to pause on.
- Before a change (the server sends `changes: true` for tools not registered read-only, craft steps too), the plugin
  waits in its queue until Premiere accepts changes (`untilReady` / `acceptsChanges`, core.ts: an action built on the
  active sequence's first clip and dropped), ~10 s quick, ~45 s patient, then BUSY with nothing changed. A refusal
  mid-command used to leave half-done edits (remove_silence: the take deleted, the pieces not laid). NOT YET PROVEN
  LIVE: an A/B against `PRE_MOTION_WAIT_READY=0` (server sends no `changes`) was cut short by a crash. Run it first
  in a fresh Premiere (restart, then alternate 0 / 1 several times) before relying on it.
- REFUSALS BUILD UP OVER A SESSION (measured 2026-12-18, same 30 s test: a rename, then building an action on the
  same clip at 0 / 0.3 / 1.3 / 4.3 s): refused 22 of 24 in a Premiere up for hours of live runs, 13 of 24 after
  reloading only the plugin, 7 of 24 after restarting Premiere. Not stale objects on our side: a sequence found
  again was refused exactly like the old one. Even a fresh Premiere refuses changes to a clip for 1-4 s+ after it
  changed, now and then: with Media Intelligence off (quick mode, ~8 s of retries) that still ends some multi-step
  crafts (remove_silence laid 4 of 5 pieces). Since then: a command's changes after its first get the long
  retries (`callStart`, core.ts), craft steps come patient (`registry.call`), and three calls held up in 10 minutes
  make the result suggest a restart (`restartHint`).
- Premiere 27.0 crashed four times on 2026-12-18 during heavy live testing (one Premiere session, dozens of runs):
  the scripting event queue (InitializePendingAdapter), Core ML (Media Intelligence), V8 GC phantom callbacks, and a
  UXP timer callback (napi_call_function from torq createTimersObject). Live results swung 14-24/24 under the same
  conditions in between. Restart Premiere before a live run that has to mean something.
- MEDIA INTELLIGENCE (Settings > Media Intelligence, pref BE.Prefs.MediaIntelligence.AnalyzeImportedMediaForMISO)
  analyses every imported clip with Core ML in the background; while it runs Premiere refuses scripted changes for
  4-30 s at a time, and Premiere crashed in Apple's Espresso (Core ML) during it (2026-12-18). Measured, 20 calls
  each, on / off: keyframes 325 s / 0.09 s, markers 238 s / 0.5 s, values 58 s / 0.06 s, trims 26 s / 0.06 s. The API
  can't change it (PreferenceKey has only AUTO_PEAK_GENERATION, IMPORT_WORKSPACE, SHOW_QUICKSTART_DIALOG; other keys:
  "not valid"). The user KEEPS IT ON (visual search is part of their editing): pre-motion must cope: patient mode
  (bridge `patient` reads the pref, sends {type:"mode"}; plugin `tries()`: ~30 s retries, 120 s calls; quick: ~8 s, 60 s). Seen 2026-12-18 (not measured apart): fast right after a Premiere restart, slower with each run's imports. Audio Volume keyframes still stalled now and then with it off (3 of 20, ending at retry
  points); 36 Volume keyframe commits in one script did not: the cause is in set_param's path, not found yet.
  Results that waited over 2 s carry `waited: {s, on}` (runCommand), errors say how long Premiere refused.
- Setting a project item's in/out (createSetInOutPointsAction; subclips too) is what makes Premiere refuse changes
  for 4-30 s afterwards (measured 2026-12-18: 25 placements with a range 133-248 s with 9-12 stalls, without a range
  0.5-1.3 s and none). So place_clip puts a range into an EMPTY span by placing the whole item after the end of its
  tracks, trimming the clips (clip in/out by whole frames) and moving them (`placeRange`, timeline.ts: 15 in 0.2 s).
  createMoveAction onto other clips OVERLAPS them on the track (no overwrite): an occupied span, and insert, still go
  through the item's in/out.
- place_clip sets the item's source in/out, places, and puts them back: when a jam broke the putting back, the item
  kept the range and every later placement took only that. It now says so, with the edit_media call that fixes it.
- `MogrtText` exists (getText / setText, font, size, faux styles, caps): `new ppro.MogrtText()`, setText, then
  `createKeyframe(it)` (Adobe's reference). But a Premiere text layer's Source Text (every .mogrt shipped with
  Premiere, Type tool titles) still has no value (getStartValue null, getValueAtTime throws "not supported for
  Color, MogrtText, or MogrtComment") and createKeyframe(MogrtText) throws "an ArbData value is required"; ppro has
  no ArbData type. So that text still can't be set. Templates made in After Effects, whose text is an Essential
  Graphics property, should take MogrtText: not yet tried live (none ships with Premiere).
- Presets live under the 2027 app folders: find_presets looks in the newest installed Premiere / Media Encoder.

Export checks (0.7, live 27.0.0): a 9 s vertical edit (remove_silence, reframe, duck_music) exported with AME 2027's
H.264 Match Source preset in about 2 s; Premiere's file measured -18.1 LUFS, the delivery -14.0 (true peak -0.9),
no black / frozen / silent stretches, length within 0.1 s of the sequence.

## Text through FCP XML (2026-12-18, live 27.0.0)

- Premiere's FCP XML (xmeml 4) importer turns a `generatoritem` "Text" (effectid Text) into a native text graphic
  (AE.ADBE Text, clip named after the generator) WITH its text, font (PostScript name), size, colour: the one way to
  put arbitrary text on the picture (`titles`, src/titles.ts). Any script renders with a font that has it (Arial left
  Malayalam blank; NotoSansMalayalam-Bold worked). The Source Text still reads null through the API afterwards.
- Measured on renders: a capital is ~0.0016 x frame height px per XML size unit (1080x1920: 20 -> 61 px; 1920x1080:
  20 -> 36 px); origin vert puts the LAST line's baseline at height/2 + vert x height, lines stacking upward;
  alignment 2 centres exactly; horiz is not exact (0.25 moved 22%); a line break is &#13; (&#10; is not one).
- The titles land in a new sequence (the API can't move clips between sequences): it is nested on a new top track.
- Caption tracks stay impossible: an imported SRT placed by overwrite, insert, a high track index, or
  createSequenceFromMedia commits and makes no caption track (DATA media type tried too).

## Still to verify in real Premiere (needs edits)

- Keyframe times on clips with speed != 1. Marker edits after the invalidation fix.
- An After Effects-authored .mogrt's text through MogrtText (27.0).
