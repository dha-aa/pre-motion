# Changelog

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
