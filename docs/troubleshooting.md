# Troubleshooting

What goes wrong, found while running pre-motion against real Premiere 26.5.2 and 27.0.0, and what to do.

## Setup

| You see | Why | Do |
|---|---|---|
| UXP Developer Tools: "Plugin Load Failed. No applications are connected to the service." | Premiere isn't running, or its developer mode is off. The setting belongs to each Premiere version: a new Premiere (2027) starts with it off. | Premiere: **Settings > Plugins > Enable developer mode**, restart Premiere, then Load again. |
| A tool says `BRIDGE_DOWN` | The panel isn't open, or not connected to this server. | **Window > UXP Plugins > Pre Motion**; it connects within 2 s. `node scripts/check.ts --premiere` checks. |
| Every result carries "Premiere is running an older build of the plugin" | `plugin-src/` was rebuilt and Premiere still runs the old build. | UXP Developer Tools: **Unload**, then **Load** (Reload sometimes keeps the old build). |
| Calls take 10-60 s, results carry `waited`, or errors say "Premiere refused changes for N s" | Premiere is analysing imported media in the background (Media Intelligence): while it runs, Premiere refuses scripted changes for 4-30 s at a time, and it crashed Premiere once (in Core ML). Measured on 27.0: 20 keyframe calls took 325 s with it on, 0.09 s with it off. | It ends by itself once the new clips are analysed, and pre-motion waits it out (up to ~30 s a change, 120 s a call). Import first, edit a little later. If you don't need visual search for a project: quit Premiere, `npm run media-intelligence off` in pre-motion's folder (`on` turns it back on, `status` says which it is), or Premiere's **Settings > Media Intelligence**. |
| `BUSY`: "Premiere is refusing changes right now: nothing was changed" | Before a change, the plugin checks that Premiere accepts changes (it builds an action and drops it) and waits in its queue up to ~10 s (~45 s with Media Intelligence on). Premiere kept refusing. | Try again in a minute: nothing was done. If it keeps happening, look for another plugin editing the timeline at the same time (below). |
| Clips move by themselves during an edit, or "The script object is no longer valid" again and again | Another UXP plugin edits the same timeline at the same time: an auto-ripple panel that polls V1 and closes gaps moves clips under pre-motion's edits. | Close that panel while pre-motion edits, or let it pause: while a pre-motion call runs, `~/.pre-motion/busy/<pid>.json` exists ({pid, cmd, since}; `PRE_MOTION_BUSY_DIR`). A plugin can skip its work while a file there is younger than a few minutes. |
| `find_presets` finds nothing | The preset folders of the newest installed Premiere and Media Encoder are searched; another install place isn't. | Set `PRE_MOTION_PRESET_DIRS`. |
| beat_markers / reframe / export checks: "needs ffmpeg" | ffmpeg or ffprobe isn't on PATH. | `brew install ffmpeg`, or set `PRE_MOTION_FFMPEG` / `PRE_MOTION_FFPROBE`. |

## While editing

| You see | Why | Do |
|---|---|---|
| "The script object is no longer valid." | Premiere briefly refuses objects right after a change, and at times refuses new edits for seconds to a minute (seen on 27.0). The plugin waits and tries again (up to about 16 s) when nothing has changed yet. | If it still fails: wait a minute and try again. An error that says Premiere had already made changes means part of the call was done: read `get_sequence` before trying again. |
| An error says what was "Already done" (remove_silence, cut_to_beat) | A later step failed after earlier ones changed the timeline. | Finish or undo by hand (Premiere's undo, one step per change): running the tool again would repeat the done part. |
| "could not put back ...'s source in/out" | place_clip sets a clip item's in/out to place a range, then restores it; Premiere refused the restore. | Run the `edit_media` call the error gives; otherwise every later placement of that item takes only that range. |
| Premiere quit during heavy scripted work | A Premiere 27.0 crash in its scripting layer (an invalid access while handing a result back to a plugin). The plugin sends one request at a time, which avoids the pressure that triggered it. | Restart Premiere and load the panel again. If it repeats, note what ran and the crash report (`~/Library/Logs/DiagnosticReports/Adobe Premiere Pro*.ips`). |
| Markers stop being added | Dozens of single marker adds in a few seconds jam marker creation in Premiere 27 for a while. | Add many at once: `add_marker` with `times` (beat_markers does). |
| Setting a title's text: UNSUPPORTED | Premiere's own titles (every template it ships, Type tool text) can't be set from a script, even in 27.0. | Change it in the Essential Graphics panel. Templates made in After Effects with the text as an Essential Graphics property can be set (27.0+). |
| Captions can't be added | No script can create captions in Premiere 26.5 / 27.0. | `captions` writes an SRT; drag it onto the timeline at 00:00. |
| `split_clip`: NOT_FOUND | No clip crosses the time on those tracks. | `get_sequence` shows where the clips are; pass `tracks` to cut only some. |
