# Changelog

## 0.9.1 (2026-12-18)

Patient where stopping halfway costs more: the live suite passes 27 of 27 (21-23 before, same Premiere session).

- Long retries where stopping halfway costs more: once a command has made a change, its later changes are retried
  for ~30 s even with Media Intelligence off, and a server-side craft's steps (remove_silence, cut_to_beat, titles...)
  are patient throughout (the long retries, the ~45 s wait before a change, the 120 s call limit). Even a freshly started Premiere refuses changes to a clip for
  1-4 s+ now and then; ~8 s of retries ended remove_silence after 4 of 5 pieces.
- When Premiere has held up three calls in ten minutes, the result says once to restart it: refusals build up over a
  long session (measured: refused 22 of 24 times, 7 of 24 after a restart).
- `npm run usage-report` (`scripts/usage-report.ts`): pre-motion's error rate, call times and result sizes from this
  computer's Claude Code transcripts, by tool; `--since` for calls after a release, `--server ae-motion` to compare.
  Before 0.9.0: 1,249 calls, 21.2% errors (ae-motion 4.3%), 4.9 s median, 1,736 characters a result.

## 0.9.0 (2026-12-18)

Fewer failures, leaner results, text on the picture, and rules to keep it that way. From 1,263 real pre-motion calls
(17.8% errors) and a day of measuring Premiere live: retries that look objects up again, calls that stop when the
server gives up, ranged placements that no longer stall Premiere, a queue that waits before changing anything,
`split_clip` without a razor, `titles` (any text and burned-in captions), edits and reviews a fraction of their old
size, an update check, a generated tool reference and enforced rules.

- `CONTRIBUTING.md` rewritten as the rules for changing pre-motion, each with the incident behind it, and a checklist
  before a commit; the rules code can check are tests (`test/rules.test.ts`): a command that commits more than once
  refreshes its objects, read-only commands never change the project, edits return only what changed, the plugin
  waits only through `pause`, one request at a time, no stdout on the server, no fixed sleeps. Following them fixed
  `set_sequence` (it built its change from a sequence its size change had invalidated) and gave `edit_media`,
  `subsequence` and `app_settings` refreshes; two polls became cancellable.

- Update check (ported from ae-motion): once a day, in the background, the newest release tag (vX.Y.Z) on GitHub;
  `get_project` says once a session when a newer pre-motion is out, the panel shows it, `check_for_updates` asks
  (`force` for now), `npm run update` checks out the newest release and runs the installer
  (`PRE_MOTION_UPDATE_CHECK=0` turns the check off).
- `docs/tools.md`, the full tool reference, generated from the server's registered tools (`npm run docs`): every
  tool's description as the model reads it, grouped as the guide's map; a test fails when it is out of date.

- Results as lean as ae-motion's: an edit returns only the clips it placed or changed, `moved` for ids that
  shifted ("V1.3-V1.8 -> V1.4-V1.9") and each track's `count`, not every clip on the track (place_clip averaged 3.6k
  characters, ae-motion's add_layer 41). `review_edit` lists the rules to fix once (`warn`), gives each rule's fix
  once, and says in a few words what the issue's own fields don't (34% smaller on the same timeline); the picture
  ending before the sound is its own rule, `black_end`.

- `titles`: text on the picture with any words, font, size and colour, in any script with a font that has it
  (Malayalam checked live): titles from lines, or burned-in captions from a clip's transcript, sized to the frame and
  placed above vertical apps' UI. Premiere's API can't set a title's text, but its FCP XML importer turns Text
  generators into native text graphics: the tool writes that XML, has Premiere import it and nests the sequence it
  makes on a new top track. Sizes and positions calibrated on rendered frames (27.0).

Fewer failures, less waiting, smaller results (from the pre-motion calls in real editing sessions: 1,263 calls,
236 errors).
- `set_param` with keyframes failed 45% of the time ("no longer valid", after the first of its three changes) and
  took 22 s at the median: each retry rebuilt the change from the parameter Premiere had just called invalid. Every
  retry now looks the clip, effect, parameter or marker up again (`set_param`, `edit_keyframes`, `grade`,
  `apply_effect`, `remove_effect`, `place_clip`, `set_clip`, `transition`, markers). `place_clip` with a source range
  placed the item it had just changed, the same way (48% failed).
- A call that timed out kept running in Premiere and held the queue, so the calls after it timed out too (up to 11
  in a row; reads answered after two minutes). The plugin now stops it at its next wait or commit.
- Commits without a fresh lookup give up after two quick tries instead of 8 s, so the whole command is run again
  with fresh objects when nothing was changed yet.
- `batch` shows each track only in the last step that listed it (earlier listings had out-of-date clip ids): 37%
  less output on real batches.
- Edits list the changed tracks' clips briefly (id, name, start, end, in, out): 5 requests to Premiere a clip instead
  of 11, so edits answer sooner and load Premiere's scripting layer less. get_sequence still has every field.
- Found the main cause of slow and failing calls: Premiere's Media Intelligence analysing imported media in the
  background. While it runs, Premiere refuses scripted changes for 4-30 s at a time (20 keyframe calls: 325 s with it
  on, 0.09 s off). `docs/troubleshooting.md` explains it. A call that waited over 2 s now says so in its
  result (`waited: {s, on}`), and an error after waiting says how long Premiere refused and where to look.
- A queue that waits for Premiere: before a command that changes the project, the plugin checks that Premiere
  accepts changes (building an action without committing it changes nothing) and waits until it does, up to ~10 s
  (~45 s with Media Intelligence on), then says BUSY with nothing changed. A refusal halfway through a command used to
  leave the edit half done. Read-only tools never wait. Not yet proven live to help (Premiere crashed during the
  comparison): `PRE_MOTION_WAIT_READY=0` sends changes at once.
- While a call runs, `~/.pre-motion/busy/<pid>.json` exists, so other plugins editing the same timeline (an
  auto-ripple panel) can pause meanwhile (`PRE_MOTION_BUSY_DIR`).
- Two speeds, chosen by Premiere's Media Intelligence setting (read from its preferences file when it changes):
  off, a change is retried for ~8 s and a call gets 60 s; on (it analyses new imports and meanwhile refuses changes),
  ~30 s and 120 s (`PRE_MOTION_PATIENT_TIMEOUT_MS`). The panel shows "patient". `get_project` says once a session
  that pauses after imports are expected. `npm run media-intelligence off | on | status` switches the setting in
  Premiere's preferences file (the API can't: only three preference keys; Premiere must be closed, each file is
  backed up once); the installer does it only with `PRE_MOTION_MEDIA_INTELLIGENCE=off`.
- `split_clip` works in Premiere 27 (its API has no razor): each clip crossing the cut is copied after the end of
  everything, the original and the copy are trimmed to the cut, and the copy moves into place. Both parts keep their
  effects and keyframes (checked live).
- Found what makes Premiere refuse changes for 4-30 s: setting a project item's in/out, which `place_clip` did
  twice for every source range (25 ranged placements took 133-248 s). A range into an empty span (every piece of
  `remove_silence` and `cut_to_beat`) now places the whole item past the end, trims the clip and moves it into
  place, leaving the item alone: 15 placements in 0.2 s. A span with clips in it still goes the old way.
- Retries ride out Premiere's spells of refusing changes for up to ~30 s (was ~8 s): measured live, a call takes
  ~10 ms normally and the spells last 8-30 s. Markers are read back whole after a change (beat_markers added its
  markers, then reported reading them failed).
- A call waits 12 s (was 4) for the panel to connect: the panel retries a dropped connection after 10 s.

## 0.8.0 (2026-11-27)

Install, check, test live, and pay less per request.
- `scripts/install.sh` (macOS): builds, checks the server starts, packages the plugin (.ccx) and registers the
  server with Claude Desktop and Claude Code (user scope; `PRE_MOTION_REGISTER=0` skips it; Claude Desktop's config
  keeps every other server and setting). `--install-plugin` tries Adobe's plugin installer. `INSTALL.md` for agents.
- `scripts/check.ts [--premiere]`: the server starts, ffmpeg / ffprobe are found, the plugin is connected and up to
  date; it names the step still missing.
- `npm run test:live` (`test/live/run.ts`): every live check against real Premiere, in a throwaway project closed
  without saving: planted faults found by review_edit, previews, batch, keyframes after trims, markers, the editing
  crafts, cuts on beats, reframing, ducking, export and delivery, title text, item marks left as they were.
- Tool listing by client: Claude Code (which loads definitions only when used) gets all 60 tools; other clients get
  the 42 an edit needs, about 4,600 tokens less per request, with the rest named in the instructions and listed by
  `load_tools` (a batch step can use them anyway). `PRE_MOTION_TOOLS=all | core` overrides.
- The token meter: the panel shows roughly how many tokens pre-motion's results have cost this session.
- `docs/troubleshooting.md`, `docs/development.md`, `CONTRIBUTING.md`; a docs test (links, the README's tool
  table against the server, every setting documented); CI (Linux and macOS, with ffmpeg).

Fixed (found by the live tests on Premiere 27.0):
- Premiere 27 crashed once under heavy scripting (an invalid access in its scripting layer while handing a result
  back). The plugin now sends Premiere one request at a time (it used to read every clip's properties at once).
- `close_project` refused to close a project in macOS's temp folder: Premiere reports /private/var/..., the path
  given was /var/... Paths are now compared with symlinks resolved.
- `add_marker` with `times` looks the sequence up again before reading the new markers back (the old object could
  be gone after the change); `beat_markers` no longer says no markers were added when Premiere added them and only
  failed reading them back.

## 0.7.0 (2026-11-27)

Every export is checked, and can be delivered ready to post.
- `export_sequence` (now) checks the file it wrote, the way an editor would scrub it, without images: black,
  frozen and silent stretches, integrated loudness and true peak, loudness per second, and its length against the
  sequence (or its in / out). Plain-words issues come first. `check: false` skips it; without ffmpeg it says so.
- `deliver: true` also writes a ready-to-post H.264 / AAC MP4 (fast start) at `loudness` LUFS (default -14 for
  social; two-pass loudnorm, true peak -1 dB) next to the export, and the check runs on that.
- `check_export`: the same check on any file, for Media Encoder jobs (queue, `encode`) once they're written.
- Ported from ae-motion's after-render check, where it caught failed renders only a person watching would see.

## 0.6.0 (2026-11-27)

Whole editing jobs in one call each. Built on the server from commands already checked live (place_clip ranges,
delete without ripple, set_clip, set_param, add_marker), so they need nothing new from Premiere.
- `remove_silence`: cuts pauses and um / uh out of a spoken take by its transcript. Keeps every word with some
  room around it, cuts silences from `min_pause`, rebuilds the take (video and linked audio) from the kept source
  ranges back to back, frame-exact, and closes the gap after it. `punch_in` alternates the framing to hide the
  jump cuts; `dry_run` shows the plan. Premiere's API has no razor, so the pieces don't keep the original clip's
  effects (the result says so).
- `duck_music`: Volume keyframes that dip the music under speech (word timings from transcripts, else the
  dialogue clips), with attack, release, no pumping across short pauses, and fades.
- `beat_markers`: a music clip's tempo and beats from its file (ffmpeg; band-normalised spectral flux, so kicks
  count as much as hi-hats and the beat isn't taken for the off-beat), as sequence markers. Within a frame on
  synthetic tracks at 96-174 BPM.
- `cut_to_beat`: lays shots back to back so every cut lands on a beat, each near its current length and within
  its media; refuses to cut over other clips unless `overwrite`.
- `animate`: push in / pull out, Ken Burns, drift (linear over the clip, so holds never freeze), punch-in, fades,
  pop, slides, keyed from each clip's current values.
- `reframe`: Scale and Position that fit clips to the frame by their real picture size (ffprobe): landscape into
  vertical fills the height, `focus` keeps the subject centred without showing past the picture's edge.
- The guide and the editing rules point to them; review_edit's fixes still name set_param where it is one call.

Fixed (found live on 27.0 while testing these):
- A command sent straight after another one could fail with "The script object is no longer valid." on its first
  read (Premiere still settling). The plugin now runs a command again when it failed that way before changing
  anything; when it fails after some of its changes, the error says so, so it isn't simply sent again.
- remove_silence and cut_to_beat say what was already done when a later step fails.
- `add_marker` takes `times`: one marker at each, in one undo step. Adding dozens of markers one call at a time
  made Premiere refuse new markers for a while; `beat_markers` now adds all its markers at once, and still returns
  the beat times if Premiere refuses them.
- At times Premiere 27 refuses new edits for seconds; the plugin now waits it out (up to about 16 s) instead of
  failing after a fraction of a second.
- `place_clip` with in / out says when Premiere couldn't put the item's own source in/out back (every later
  placement would take only that range), and gives the edit_media call that restores it.
- `cut_to_beat` cuts each shot to its planned beat from where the previous one really ended: frame rounding no
  longer drifts the later cuts off the beat, and its `end` is the real end.

## 0.5.0 (2026-11-27)

The model knows which tool to use, and checks its own cut.
- `guide`: which tool does each job (a map of all 53), and how-tos per area (workflow, design, cutting, motion,
  color, audio, speech, titles, deliver) with 42 example calls. A test checks every example against the real
  schemas, so the guide can't teach an argument that doesn't exist. Claude Code shows only tool names until one is
  loaded; the instructions now send the model to `guide` first, and `get_project` says so until it has been read.
- `review_edit`: a senior editor's critique of a sequence without rendering: black gaps and sub-frame seams (the
  black flashes found live), flash frames, shots under 1 s among longer ones, runs of equal-length shots, jump
  cuts not covered by b-roll or a punch-in, cuts that change nothing, too many transitions, footage past 120%
  (vertical: past filling the height), stills that never move, invisible and disabled clips, hidden tracks, music
  not ducked under dialogue or stopping dead, boosted levels, a slow open on vertical. Each issue has its time,
  clips and a fix; repeats are grouped unless `all`. Music tracks are guessed from audio-only files and named in
  `assumed`; `music_tracks` corrects them.
- `preview_frame`: several times come back as one tiled image (`sheet: false` for one each): six frames cost
  about one image instead of six.
- `batch`: every step is checked before any runs (a bad step 9 no longer leaves steps 1-8 done); `as` names a
  step for `"$name.path"` references (a misspelt name is an error, a plain `"$word"` stays text); `defaults`
  shares arguments per tool; `"$$"` is a literal `"$"`; server tools (`review_edit`, `measure_frames`,
  `captions`...) can be steps.
- The editing rules are shared by the instructions and the guide (`src/guide.ts`).

Checked live on Premiere 27.0.0, and fixed:
- A change right after another one could fail with "The script object is no longer valid." after part of it was
  done (`set_param` volume keyframes straight after trimming the clip: the keyframes landed, their easing did not,
  and the call reported an error). Premiere briefly rejects even fresh objects after a transaction; every change
  now builds its actions again a moment later when that happens (nothing has been applied at that point).
- `find_presets` found nothing on Premiere 2027: it looked only in the 2026 folders. It now looks in the newest
  installed Premiere and Media Encoder.
- `set_param` on a title's text: Premiere 27.0 adds `MogrtText`, used now for templates whose text takes it. A
  Premiere text layer (every template shipped with Premiere) still can't be set from a script in 27.0; the error
  says so plainly instead of "doesn't take text".

## 0.4.0 (2026-10-31)

- `captions`: SRT or WebVTT from a clip's transcript, timed on the sequence: 1-2 balanced lines, cues ending at
  sentence ends, pauses and clauses (when full, before "and", "that", "because"... rather than mid-phrase), no line
  ending on "the" / "a" / "to"..., lone words joined to a neighbour, each cue held a little without overlapping the
  next. Premiere 26.5's API can't create captions (caption tracks are read-only; an imported SRT can't be placed
  by script: silently ignored, or "Invalid parameter." once it has an in/out): the user drags the file onto the
  timeline, which makes an editable caption track.
  Clean verbatim by default, as broadcast subtitles are: no um / uh, stutters or restarts ("your your life",
  "you can you can"), and no full stop where the speaker only paused ("I would say is." -> "is:"); repeats across
  sentences and for emphasis stay. Cues too fast to read (over 20 characters a second) stay longer, delaying the
  next by at most 0.5 s. `clean: false` keeps every word.
- `insert_mogrt` waits for the template to load: Premiere adds a graphic's Text effect a moment after inserting it,
  so it seemed to have none.
- `set_param` on a graphic's text says it needs Premiere 27.0 (MogrtText) instead of "Illegal Parameter type".

## 0.3.0 (2026-10-31)

Colour work without guessing or pictures.
- `measure_frames`: Lumetri-scope numbers from rendered frames (luma p5 / p50 / p95, RGB, saturation, clipping,
  white balance on near-neutral pixels), per clip or per time, optionally for a region; with a reference clip,
  what each clip needs to match (exposure in stops, shadows, highlights, saturation, warmer / cooler). A few hundred
  tokens where matching by eye took a dozen images.
- `grade`: Lumetri Color settings by name (exposure, contrast, highlights, shadows, whites, blacks, temperature,
  tint, saturation, vibrance, faded film, sharpen, vignette...) on several clips in one undo step; adds a Lumetri
  Color where there is none; reads and resets. Lumetri repeats parameter names in its sections, so each is found
  under its own section heading rather than by index.
- `set_param` takes Opacity's Blend Mode by name (screen, soft light, multiply...); `get_clip` shows it by name.
- `get_clip` leaves out Premiere's internal parameters (Lumetri's stored data, unused slots, curves and wheels
  with no value, Opacity's second Blend Mode) unless `all`: a clip with Lumetri Color, 4,256 -> 3,162 characters
  live. `grade` without settings reads the same grade in about 200.
- `apply_effect`'s example match name was wrong (`AE.ADBE Gaussian Blur 2`).

## 0.2.1 (2026-10-31)

- `close_project` takes the path of the project to close and refuses when another one is active (a discard once
  closed the wrong project, because the active project is whichever the user last clicked).
- `watch_events` start / read: collecting no longer blocks other tools, so an export's or encode's events can be
  caught (the plugin runs one command at a time; a blocking listen held them back).
- `transcribe` import fails clearly: Premiere 26.5.2 accepts an imported transcript and then keeps none.
- `app_settings` changes one scratch disk at a time (the schema demanded all six).
- `insert_mogrt` from a library names what to check when Premiere can't find the template.

## 0.2.0 (2026-10-30)

Covers the rest of Premiere's 26.5 UXP API. 18 new tools: `get_item`, `edit_media` (subclips, relink, proxies,
offline, footage interpretation, LUTs), `transcribe` (Premiere's Speech to Text, word timings on the timeline),
`metadata` (XMP, project metadata, media cache, C2PA), `new_project`, `close_project`, `import_from` (sequences,
After Effects comps), `duplicate_sequence`, `subsequence`, `selection`, `detect_scenes` (Scene Edit Detection),
`edit_keyframes`, `encode` (Media Encoder), `export_timeline` (AAF, FCP XML, OTIO), `source_monitor`, `properties`,
`app_settings`, `watch_events`. `set_sequence` / `get_sequence` cover every sequence setting and the zero point;
`apply_effect` inserts at an index; `insert_mogrt` takes Creative Cloud Library templates.

Fixed after live testing on 26.5.2: frame-exact source trims (sub-frame gaps made black frames), one transition
change per transaction, objects re-read after each change, reads retried while Premiere settles, explicit undefined
arguments left out, volume in dB, transitions read as a count, built-in effects can't be removed, `place_clip`
reports only new clips.

## 0.1.0 (2026-10-30)

First version, built from Adobe's Premiere UXP reference, `@adobe/premierepro` 26.5.0 and Adobe's sample panel;
tested against a fake Premiere, not yet against real Premiere.

- Bridge: server listens on 127.0.0.1 with a token, the UXP panel connects (several servers at once), one command
  at a time, timeouts cancel queued commands, outdated plugin builds are reported.
- Tools: `get_project`, `import_media`, `create_bin`, `edit_item`, `open_project`, `save_project`, `find_presets`,
  `get_sequence`, `create_sequence`, `set_sequence`, `set_track`, `add_marker`, `edit_marker`, `place_clip`,
  `set_clip`, `duplicate_clip`, `delete_clips`, `split_clip`, `transition`, `insert_mogrt`, `list_effects`,
  `get_clip`, `apply_effect`, `remove_effect`, `set_param`, `preview_frame`, `export_sequence`, `batch`,
  `run_script`, `uxp_docs`.
- Every change is one undo step (`lockedAccess` + `executeTransaction`).
