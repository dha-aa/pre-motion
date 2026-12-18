# pre-motion

An MCP server that lets an MCP client (Claude Code, Claude Desktop) edit in a live Adobe Premiere Pro: import
media, build sequences, cut, trim and arrange clips, add transitions, effects, keyframes, titles and markers,
look at frames, and export. Sibling of [ae-motion](https://github.com/dha-aa/ae-motion) (After Effects) and
[photoshop-mcp](https://github.com/dha-aa/ps-mcp).

```
MCP client --stdio--> server (src/, Node) <--WebSocket 127.0.0.1 + token-- UXP plugin in Premiere (plugin/)
```

Premiere's scripting API is UXP ([Adobe's reference](https://developer.adobe.com/premiere-pro/uxp/)); the plugin is
typed with Adobe's own declarations (`@adobe/premierepro`). A UXP plugin can only make outgoing connections, so
the server listens and the plugin connects to it. Each server writes `~/.pre-motion/bridges/<pid>.json` (port +
token, mode 0600); the plugin checks that folder every 2 s and connects to every server it finds, so several
Claude sessions can share one Premiere. Commands run one at a time. Every change is made inside
`project.lockedAccess` and committed with `executeTransaction`: one tool call is one undo step in Premiere.

Status: **0.8.0.** Built from Adobe's Premiere UXP docs and type declarations (26.5) and tested against a fake
Premiere (`npm test`). Run and fixed against real Premiere 26.5.2 and 27.0.0 (quirks in `CLAUDE.md`).

## Setup

Needs Node 22.18+, ffmpeg (for beat_markers, reframe and checking exports) and Premiere Pro 26.2+ (26.5 or 27.0
recommended; tested live on 26.5.2 and 27.0.0). On macOS:

```bash
./scripts/install.sh
```

It builds the server and the plugin, checks the build, packages the plugin (`dist/pre-motion-<version>.ccx`) and
registers the server with Claude Desktop and Claude Code (`PRE_MOTION_REGISTER=0` skips that). Then load the plugin
once:

1. Premiere: **Settings > Plugins > Enable developer mode**, then restart Premiere (each Premiere version has its own
   setting: 2026 and 2027 each need it).
2. **Adobe UXP Developer Tools**: **Add Plugin** > `plugin/manifest.json` > **Load**, and accept the full file access
   prompt (the plugin reads the bridge folder). Or double-click the `.ccx`, or run the installer with
   `--install-plugin`.
3. Premiere: **Window > UXP Plugins > Pre Motion**. The panel shows "Connected to 1 MCP server" once a server runs.

`node scripts/check.ts --premiere` says what, if anything, is still missing. AI agents installing it: `INSTALL.md`.
Something wrong: `docs/troubleshooting.md`.

By hand instead: `npm install && npm run build`, then `claude mcp add -s user pre-motion -- node
/absolute/path/to/pre-motion/dist/index.js`. After changing `plugin-src/`, run `npm run build` and **Unload** /
**Load** the plugin in UXP Developer Tools (the server warns in every result while Premiere runs an older build).

## Tools

The full reference, every tool's description as the model reads it: [docs/tools.md](docs/tools.md) (generated from
the server: `npm run docs`).

Ids: sequences and project items have string ids from `get_project`. Clips are `V1.2` = track V1, 2nd clip from
the left. The API gives clips no ids of their own, so these are positions: every edit returns the clips it changed,
the ids that shifted and each track's clip count. Times are seconds on the timeline (snapped to frames).

| Group | Tool | What it does |
|---|---|---|
| Project | `get_project` | Project, its sequences, and the bin tree (id, kind, media path, duration). |
| | `import_media` | Import files into a bin; returns the new items. |
| | `create_bin` / `edit_item` | Make bins; rename, move, label or delete items (sequences too). |
| | `open_project` / `save_project` | Open a .prproj; save, or save as. |
| | `find_presets` | Export (.epr), sequence (.sqpreset) and .mogrt files installed with Premiere / Media Encoder. |
| Sequences | `get_sequence` | Settings, tracks with clips (start, end, source in/out, item), transitions, markers. |
| | `create_sequence` | From clips, a preset, or empty; width / height / fps (1080x1920 for vertical). |
| | `set_sequence` | Activate, rename, size / fps, in / out, work area, playhead. |
| | `set_track` | Rename, mute. |
| | `add_marker` / `edit_marker` | Markers on a sequence or source clip: comment, chapter, colour, duration; move, delete. |
| Timeline | `place_clip` | Overwrite or insert an item at a time on V / A tracks, optionally only a source range. |
| | `set_clip` | Move (start or shift), trim (end, source in / out), rename, enable / disable; several clips as one undo. |
| | `duplicate_clip` / `delete_clips` | Copy a clip with its effects; delete clips, optionally rippling. |
| | `split_clip` | Razor at a time on some or all tracks; each part keeps its effects and keyframes. |
| | `transition` | Video transitions at clip starts / ends (default Cross Dissolve), or remove them. |
| | `remove_silence` | Cut pauses and um / uh out of a spoken take by its transcript; rebuilds it from the kept ranges and closes the gap; optional punch-in on alternate pieces. |
| | `cut_to_beat` | Lay shots back to back so every cut lands on a beat (Beat markers or given times). |
| | `insert_mogrt` | Put a motion graphics template (title, lower third) on the timeline. |
| Effects | `list_effects` | Installed video effects, audio effects, transitions. |
| | `get_clip` | A clip's effects with their parameters' values and keyframe times (internal ones with `all`). |
| | `apply_effect` / `remove_effect` | Add effects (video by name or match name, audio by name); remove them. |
| | `set_param` | A value or keyframes (linear / bezier / hold) on any parameter: Motion, Opacity (blend mode by name), Volume, effects, MOGRT text. |
| | `animate` | Ready-made moves keyed from the clip's current values: push in / pull out, Ken Burns, drift, punch-in, fades, pop, slides. |
| | `reframe` | Fit clips to the frame by their real picture size (ffprobe), e.g. landscape into vertical, with the subject centred. |
| | `grade` | Lumetri Color by name (exposure, temperature, tint, saturation, vibrance, faded film, vignette...), several clips in one undo step. |
| Media | `get_item` | One item in full: interpretation (fps, pixel aspect, alpha, fields), proxy, LUTs, multicam, transcript, XMP. |
| | `edit_media` | Subclip, relink, proxy, offline, refresh, interpret fps / pixel aspect / alpha / fields, scale to frame, input LUT, in / out. |
| | `transcribe` | Premiere's Speech to Text: transcribe an item, get its words with source and timeline times, import a transcript. |
| | `duck_music` | Volume keyframes that lower music under speech (transcript word timings, or the dialogue clips), with fades. |
| | `beat_markers` | A music clip's tempo and beats (ffmpeg), as sequence markers. |
| | `captions` | SRT / WebVTT from a clip's transcript, timed to the timeline (drag it onto the timeline for a caption track). |
| | `titles` | Text on the picture with any words, font, size and colour: titles from lines, burned-in captions from a transcript (native text graphics, nested on a new top track). |
| | `metadata` | XMP and project metadata get / set, metadata fields, purge the media cache, content credentials (C2PA). |
| Whole | `new_project` / `close_project` | Create a project; close one (only with save or discard). |
| | `import_from` | Sequences from another .prproj, compositions from an After Effects .aep. |
| | `duplicate_sequence` / `subsequence` | Copy a sequence; make one from a time range. |
| | `selection` | Read / set / clear the timeline selection; read the Project panel selection. |
| | `detect_scenes` | Scene Edit Detection: cut at shot changes, or markers, or subclips. |
| | `edit_keyframes` | List keyframes with values and interpolation; delete some, a range or all; change interpolation. |
| | `encode` | Queue a file or item in Media Encoder. |
| | `export_timeline` | AAF (with options), Final Cut Pro XML, OpenTimelineIO. |
| | `source_monitor` | Open an item or file, move, play, close. |
| | `properties` | Named values stored in the project or a sequence. |
| | `app_settings` | Preferences, scratch disks, ingest, graphics white level, AE / AME installed. |
| | `watch_events` | Listen for project, selection, sequence, render, import / export events for some seconds. |
| Output | `preview_frame` | PNG frames at up to 9 times, to check the edit; several times come back as one tiled image. |
| | `measure_frames` | Scope numbers per clip or time (exposure, white balance, saturation, clipping), and what matches a reference clip. |
| | `export_sequence` | Render with an .epr preset now (waits for the file, then checks it) or queue it in Media Encoder; `deliver` adds a ready-to-post MP4 at a loudness target (-14 LUFS). |
| | `check_export` | Scrub a rendered file without images: black, frozen and silent stretches, loudness and true peak, length. |
| | `review_edit` | Critique of the cut without rendering: black gaps, sub-frame seams, flash frames, rhythm, jump cuts, transitions, scale, frozen stills, music ducking and fades, levels; the rules to fix listed apart from notes, each rule's fix once. |
| Other | `guide` | Which tool does each job, and how-tos per area (cutting, motion, colour, audio, speech, titles, delivery) with example calls checked against the real schemas. No Premiere needed. |
| | `batch` | Several calls in one request, all checked before any runs; `as` names a step for `"$name.items.0.id"`, `defaults` shares arguments. |
| | `run_script` | JavaScript in the plugin with `ppro` and `project` (off unless `PRE_MOTION_ALLOW_SCRIPT=1`). |
| | `uxp_docs` | Search and read Adobe's Premiere UXP reference (cached). |
| | `check_for_updates` | Is a newer pre-motion release out (GitHub tags, checked once a day; `npm run update` installs it). |

Errors are `{error:{code,message,hint}}` with `code` one of `NOT_FOUND`, `BAD_ARGS`, `PR_ERROR`, `BUSY`,
`BRIDGE_DOWN`, `TIMEOUT`, `FORBIDDEN`, `UNSUPPORTED`.

## Configuration

| Variable | Default | |
|---|---|---|
| `PRE_MOTION_ALLOWED_DIRS` | home, temp folder, `/Applications` | Folders path arguments may point into (`:`-separated). |
| `PRE_MOTION_ALLOW_SCRIPT` | off | `1` enables `run_script`. |
| `PRE_MOTION_TOOLS` | by client | `all` lists every tool, `core` leaves out the 20 rarely used ones (named in the instructions, listed by `load_tools`). By default Claude Code gets all (it loads definitions only when used), other clients the core: about 4,600 tokens less per request. |
| `PRE_MOTION_TIMEOUT_MS` | 60000 | One command's time limit (the plugin stops a command the server gave up on). |
| `PRE_MOTION_PATIENT_TIMEOUT_MS` | 120000 | The same while Premiere's Media Intelligence is on (read from Premiere's preferences): Premiere then refuses changes for up to ~30 s at a time, and the plugin retries that long. |
| `PRE_MOTION_EXPORT_TIMEOUT_MS` | 1800000 | An export's time limit. |
| `PRE_MOTION_CONNECT_WAIT_MS` | 12000 | How long a call waits for the plugin to connect before BRIDGE_DOWN. |
| `PRE_MOTION_PREMIERE_PREFS` | 1 | `0`: don't read Premiere's preferences file (`get_project` then never notes Media Intelligence). |
| `PRE_MOTION_MEDIA_INTELLIGENCE` | unset | `off`: the installer turns Premiere's Media Intelligence off (when Premiere is closed). Unset, it stays as you set it. |
| `PRE_MOTION_PRESET_DIRS` | The newest installed Premiere's and Media Encoder's preset folders, `~/Documents/Adobe` | Where `find_presets` looks. |
| `PRE_MOTION_FFMPEG` / `PRE_MOTION_FFPROBE` | found on `PATH` (and Homebrew's folders for ffmpeg) | ffmpeg for beats, export checks and delivery; ffprobe for reframe. |
| `PRE_MOTION_WAIT_READY` | 1 | `0`: changes go to Premiere at once instead of waiting until it accepts them. |
| `PRE_MOTION_TITLES_DIR` | `~/.pre-motion/titles` | Where `titles` writes the FCP XML it has Premiere import. |
| `PRE_MOTION_BUSY_DIR` | `~/.pre-motion/busy` | While a call runs, `<pid>.json` ({pid, cmd, since}) is here: other plugins editing the timeline can pause meanwhile. |
| `PRE_MOTION_BRIDGE_DIR` | `~/.pre-motion/bridges` | Must match the plugin's (it reads the default). |
| `PRE_MOTION_UPDATE_CHECK` | 1 | `0`: no update check (once a day, GitHub's release tags, in the background). |
| `PRE_MOTION_UPDATE_URL` / `PRE_MOTION_UPDATE_CACHE` | GitHub's tags API, `~/.pre-motion/update.json` | Where the update check asks and keeps its answer (the panel reads it too). |
| `PRE_MOTION_DOCS_DIR` / `PRE_MOTION_DOCS_TREE_URL` / `PRE_MOTION_DOCS_RAW_URL` | `~/.pre-motion/docs`, Adobe's GitHub | Where `uxp_docs` caches and fetches Adobe's reference. |
| `PRE_MOTION_REGISTER` | on | `0`: the installer doesn't register with Claude Desktop / Claude Code. |

## Development

```bash
npm run build      # src/ -> dist/ (server), plugin-src/ -> plugin/js/main.js (plugin)
npm test           # build + unit, plugin (vm + fake Premiere) and end-to-end (stdio + WebSocket) tests
npm run test:live  # every live check against real Premiere, in a throwaway project (needs the panel open)
npm run typecheck
node scripts/call.ts steps.json   # run tool calls through the built server against real Premiere
```

How it fits together, adding a tool, tests and releasing: `docs/development.md`. Rules: `CONTRIBUTING.md`.

Adobe's documentation and the `@adobe/premierepro` declarations are Apache-2.0. This project is MIT.
