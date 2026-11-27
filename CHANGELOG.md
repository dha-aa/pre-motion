# Changelog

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
