# Tool reference

63 tools. Generated from the server (`npm run docs`): each tool's description is what the model reads in `tools/list`, which also carries the full argument schema. The `guide` tool serves how-tos with example calls checked against these schemas.

## Conventions

- Ids: sequences and project items have string ids (`get_project`). Clips are positions: `V1.2` is track V1, the 2nd clip from the left. Tracks are `V1`, `A2` (V1 is the bottom video track).
- Edits return only what they changed: the clips placed or changed (id, name, timing), `moved` for ids that shifted (`"V1.3-V1.8 -> V1.4-V1.9"`) and each track's `count`. `get_sequence` reads the rest. Results leave out default values.
- Units: seconds on the sequence timeline (snapped to frames); source in / out in seconds from the media start; colours `[r,g,b]` 0-1; Motion Position `[x,y]` normalised to the frame; Scale %; Opacity 0-100; Volume dB.
- Every change is one undo step in Premiere. A call that changes the project first waits until Premiere accepts changes (nothing is done meanwhile); `BUSY` means it kept refusing and nothing changed.
- Errors are `{error: {code, message, hint}}`: follow the hint. A result that waited over 2 s on Premiere says so (`waited`).
- `batch` runs several calls in one request, with `$name.path` references to earlier results.
- Which tools a client sees: Claude Code all of them (it loads definitions only when used); other clients the core, the rest named in the instructions and listed by `load_tools` (`PRE_MOTION_TOOLS`).

## Tools

### Start and server

| Tool | Changes the project | What it does |
|---|---|---|
| `guide` | no | **Guide.** Which tool does each job, and how-tos per area with example calls checked against the real schemas. No Premiere needed: call it before editing, and an area's topic before using its tools. Default topic: tools (the map, listing the topics). |
| `get_project` | no | **Get project.** The open project: name, path, its sequences (id, name, which is active) and the bin tree of project items (id, name, kind, media path, duration in s). Start here. |
| `batch` | yes | **Batch.** Runs several tool calls in order in one request. Every step is checked before any runs; it stops at the first error (earlier steps stay done, each its own undo). Name a step with as and pass "$name.items.0.id" (or "$2.items.0.id") for part of its result; "$$" is a literal "$". defaults: {tool: args} merged under every step of that tool. A track a later step lists again is shown only there (earlier results name it in tracks_later). Not for preview_frame, run_script or opening / closing projects. |
| `load_tools` | no | **Load tools.** Lists tools this client doesn't list yet (named in the instructions), so their arguments show: pass their names, or none for all. A batch step can use them without this. |
| `uxp_docs` | no | **UXP docs.** Adobe's Premiere UXP reference (classes, methods, constants, events; Apache-2.0): search it with query, then read a page, or one section of it (a method name). Check a signature here before writing run_script code. |
| `check_for_updates` | no | **Check for updates.** Whether a newer pre-motion release exists (GitHub version tags): current and latest versions, update_available and, when there is one, how to update. Uses the day's cached answer unless force. Off when PRE_MOTION_UPDATE_CHECK=0. |
| `run_script` | yes | **Run UXP script.** Last resort, when no tool covers it: runs JavaScript inside the plugin as an async function body with ppro (require('premierepro')), uxp and project (the active project) in scope; returns its JSON-serialisable return value. Changes go through project.lockedAccess + executeTransaction (uxp_docs). Off unless PRE_MOTION_ALLOW_SCRIPT=1. |

### Project and media

| Tool | Changes the project | What it does |
|---|---|---|
| `import_media` | yes | **Import media.** Imports files (video, audio, images, .aep, .psd) into the project, into a bin or the root. Returns the new project items. |
| `create_bin` | yes | **Create bin.** Creates a bin (folder) in the project panel, or a search (smart) bin that shows the items matching query. |
| `edit_item` | yes | **Edit project item.** Renames a project item (clip, bin or sequence), moves it into a bin, sets its label colour, or deletes it (a sequence is deleted with its timeline; media used in a sequence stays on the timeline offline). |
| `get_item` | no | **Get project item.** Everything about one project item: media path, duration, in/out, offline, proxy, footage interpretation (fps, pixel aspect, alpha, fields), LUTs, multicam, transcript, markers; with metadata: its XMP and project metadata. |
| `edit_media` | yes | **Edit source media.** Changes a clip project item: make a subclip (name + start/end in source s), relink to another file, attach a proxy, take offline, refresh, interpret as another fps or pixel aspect, alpha / field handling (Premiere's codes, as get_item shows), scale to frame size, input LUT, set or clear its in/out. |
| `open_project` | yes | **Open project.** Opens a .prproj file and makes it the active project. |
| `new_project` | yes | **New project.** Creates a .prproj at path and makes it the active project (the open one stays open). |
| `save_project` | yes | **Save project.** Saves the project, or saves a copy with path (Save As: the copy becomes the open project). |
| `close_project` | yes | **Close project.** Closes the active project, only if it is the one at path (the user may have switched projects). Unsaved changes are kept only with save: true; discard: true closes without saving (they are lost). |
| `import_from` | yes | **Import from project.** Imports sequences from another .prproj (by id, or all), or compositions from an After Effects .aep (by name, or all) as dynamically linked clips. |
| `find_presets` | no | **Find presets.** Export presets (.epr, for export_sequence), sequence presets (.sqpreset, for create_sequence) and motion graphics templates (.mogrt, for insert_mogrt) installed with Premiere and Media Encoder. |
| `metadata` | yes | **Metadata.** Media metadata: get or set an item's XMP (raw XMP packet) or project metadata, list the Project panel's metadata columns, add a project metadata field, purge the media cache, or read a file's content credentials (C2PA manifest). |
| `properties` | yes | **Properties.** Named values stored in the project or a sequence (for notes and state that should travel with the project): get, set, clear. |
| `app_settings` | yes | **App settings.** Premiere and project settings: preferences (auto peak files, import workspace, start screen), the project's scratch disks and ingest, graphics white level, and whether After Effects / Media Encoder are installed. Without changes it reads them all. |

### Sequences

| Tool | Changes the project | What it does |
|---|---|---|
| `get_sequence` | no | **Get sequence.** A sequence's settings (size, fps, duration, in/out, work area, playhead), its tracks top to bottom with their clips (id "V1.2", name, start, end, source in/out, item_id; s) and transitions, and its markers. Defaults left out: enabled, speed 1, unselected. |
| `create_sequence` | yes | **Create sequence.** Creates a sequence and makes it active. From item_ids: settings match the first clip and the clips are placed in order. Or from a .sqpreset (find_presets). width/height/fps override either: 1080x1920 for vertical (Reels, TikTok, Shorts), 1080x1080 or 1080x1350 for feeds. |
| `set_sequence` | yes | **Set sequence.** Changes a sequence: make it active (opens its timeline), rename, frame size / fps, in and out points, work area, playhead. |
| `duplicate_sequence` | yes | **Duplicate sequence.** Copies a sequence (as Premiere's Duplicate), optionally renamed. Returns the copy. |
| `subsequence` | yes | **Subsequence.** Makes a new sequence from the part of a sequence between from and to (its in/out are set there first), like Make Subsequence. |
| `set_track` | yes | **Set track.** Renames a track or mutes / unmutes it (video tracks: hides them). |
| `add_marker` | yes | **Add marker.** Adds a marker to a sequence or a project item, or one at each of times (same name, comment, colour; one undo step: use it for many markers, not many calls). Chapter markers become chapters in exported files. |
| `edit_marker` | yes | **Edit marker.** Changes or deletes a marker of a sequence or project item, picked by its index or guid from get_sequence. |
| `selection` | yes | **Selection.** Reads what is selected in the timeline and the Project panel; select sets the timeline selection to these clips, clear empties it. |

### Cutting

| Tool | Changes the project | What it does |
|---|---|---|
| `place_clip` | yes | **Place clip.** Puts a project item (clip, image, audio or sequence) on the timeline at a time: overwrite (replaces what is there) or insert (pushes later clips right). in/out take only part of the source. A track past the last one is created. Returns the changed tracks' clips: ids are by position ("V1.2"), so read them again after an edit. |
| `set_clip` | yes | **Set clip.** Changes clips on the timeline: move (start, or shift by), trim (end on the timeline; in/out in the source), rename, enable / disable. Several clips at once, as one undo. Returns the changed tracks' clips: ids are by position ("V1.2"), so read them again after an edit. |
| `duplicate_clip` | yes | **Duplicate clip.** Copies a clip (with its effects) to another time and/or track: offset in s, tracks up (+) or down (-). Returns the changed tracks' clips: ids are by position ("V1.2"), so read them again after an edit. |
| `delete_clips` | yes | **Delete clips.** Removes clips from the timeline. ripple closes the gaps (later clips move left). Linked audio is not removed unless listed. Returns the changed tracks' clips: ids are by position ("V1.2"), so read them again after an edit. |
| `split_clip` | yes | **Split (razor).** Cuts tracks at a time (the razor tool), on the given tracks or all of them; linked clips are cut too. Returns the changed tracks' clips: ids are by position ("V1.2"), so read them again after an edit. |
| `remove_silence` | yes | **Remove silence.** Cuts the pauses (and um / uh) out of a spoken take, by its transcript (transcribe it first): keeps every word with pad s around it, cuts silences of min_pause s or more, rebuilds the take from the kept source ranges back to back (video and linked audio) and closes the gap after it. punch_in alternates Scale (100% / +N%) on the pieces to hide the jump cuts. dry_run returns the plan only. The rebuilt pieces don't keep the original clip's effects. |
| `cut_to_beat` | yes | **Cut to beat.** Lays video clips back to back from start so every cut lands on a beat: each shot ends on the beat nearest its current length, at least min_length, within its media. Beats: the given times, or the sequence's Beat markers (beat_markers). Rebuilds the shots from their source ranges (with linked audio); refuses when other clips are in the way unless overwrite. dry_run returns the plan. |
| `detect_scenes` | yes | **Scene edit detection.** Premiere's Scene Edit Detection on clips: cut them at every shot change, add markers there, or make a subclip per shot. Runs in the background; check get_sequence after. |
| `transition` | yes | **Transition.** Adds or removes a video transition at the start, end or both ends of clips (between two clips it spans the cut). name: a match name or words from list_effects kind transition (default: Cross Dissolve). |
| `review_edit` | no | **Review edit.** Critiques a sequence the way a senior editor would, without rendering (cheap): black gaps and sub-frame seams, flash frames, shots too short or all the same length, jump cuts not covered by b-roll or a punch-in, cuts that change nothing, too many transitions, footage scaled past 120%, stills that never move, invisible or disabled clips, hidden tracks, music not ducked under dialogue or not faded out, boosted levels, a slow open on vertical. Each issue has the rule, time, clips and what is wrong; warn names the rules to fix (the rest are notes, judgement calls); fixes gives each rule's fix once. Run it after each pass of the edit and fix every warning; notes are judgement calls. |

### Sound and music

| Tool | Changes the project | What it does |
|---|---|---|
| `duck_music` | yes | **Duck music.** Lowers music under speech with Volume keyframes: dips amount dB (relative to level) from attack s before each line to release s after, staying down across short pauses, and fades in / out. Speech comes from the dialogue clips' transcripts (word timings) where their items have one, else from the clips themselves. Music: given clips, or guessed (long audio-only files, as review_edit does). Replaces the music's Level keyframes. |
| `beat_markers` | yes | **Beat markers.** Finds the beats of a music clip (ffmpeg decodes its file; tempo from onsets) and puts sequence markers on them, named Beat (every: every Nth beat, e.g. 2 or 4 for cuts on bars). Returns the tempo and the beat times on the timeline; cut_to_beat uses the markers. markers false only returns the times. |

### Effects, motion and colour

| Tool | Changes the project | What it does |
|---|---|---|
| `list_effects` | no | **List effects.** Video effects (name and match name), audio effects, or video transitions installed in Premiere, filtered by words. |
| `get_clip` | no | **Get clip.** One clip's effects in order (index, name, match name) with their parameters: index, name, value (at time, default the clip's start) and keyframe times (s on the timeline) when animated. Leaves out Premiere's internal parameters (and Lumetri's curves and wheels, which have no value) unless all. For Lumetri Color, grade without settings is shorter. |
| `apply_effect` | yes | **Apply effect.** Adds an effect to the end of clips' effect stacks. Video: a match name or name from list_effects ("AE.ADBE Gaussian Blur 2", "Lumetri Color"); audio: the display name ("Vocal Enhancer"). Then set_param. |
| `remove_effect` | yes | **Remove effect.** Removes an effect from clips (Motion, Opacity, Volume and the other built-in ones can't be removed). |
| `animate` | yes | **Animate clips.** A ready-made move on video clips, keyed from each clip's current Scale / Position / Opacity: push_in / pull_out (Scale ±amount% over the clip, linear, so holds never freeze), ken_burns (push + drift), drift (Position), punch_in (Scale +amount%, hides a jump cut), fade_in / fade_out / fade (Opacity, duration s), pop (Scale 0 → 108% → 100%), slide_in / slide_out (from / to one frame away, direction). Replaces the keyframes of the parameters it sets (fade and push can be combined: they set different ones). |
| `reframe` | yes | **Reframe.** Fits video clips to the sequence frame by their real picture size (read with ffprobe): cover fills the frame (landscape into 9:16 vertical scales to fill the height), contain shows all of it. focus [x,y] 0-1 is the point of the source to keep centred (the subject); the frame never shows past the picture's edge. Sets Motion Scale and Position. Footage marked Scale to Frame Size in Premiere is already scaled: leave it out. |
| `set_param` | yes | **Set parameter.** Sets an effect parameter on a clip: one value (removes its animation), or keyframes at timeline times with linear / bezier (eased) / hold interpolation. Motion Position is [x,y] normalised to the frame (0.5,0.5 = centre); Scale in %, Rotation in degrees, Opacity 0-100, Volume Level in dB; Opacity Blend Mode by name (screen, soft light, multiply, overlay, normal...). A MOGRT text parameter takes the new text. For Lumetri Color use grade. |
| `edit_keyframes` | yes | **Edit keyframes.** One parameter's keyframes: list them (time, value, interpolation), delete some (times, or a from..to range, or all), or change the interpolation at given times. Times are on the timeline in s; values as get_clip shows them. |
| `grade` | yes | **Grade (Lumetri Color).** Sets Lumetri Color settings by name on video clips, in one undo step; a clip without a Lumetri Color gets one. Without settings it reads them. Returns each clip's settings that differ from the defaults. Match shots with measure_frames (reference): its exposure is in stops for exposure; warmer = temperature up, magenta = tint up; saturation is a ratio (x100). The same settings on several clips = a shared look. |
| `measure_frames` | no | **Measure frames.** Lumetri-scope numbers for rendered frames, without images (cheap): luma p5/p50/p95 (exposure), mean RGB, saturation, clipped / crushed share, and neutral = red and blue relative to green on near-grey pixels (white balance; 1,1 is neutral). Per clip (samples spread over each) or per time. With reference: match = what each clip needs to look like it (exposure in stops for grade; shadows / highlights as luma changes; saturation as a ratio; white_balance warmer or cooler). Measures the whole render (every track). Shots of different things differ naturally (a bright field vs a dark sky): match like with like through region, and treat match as a starting point. |

### Titles, speech and captions

| Tool | Changes the project | What it does |
|---|---|---|
| `insert_mogrt` | yes | **Insert motion graphics template.** Puts a .mogrt (title, lower third; find_presets kind mogrt) on the timeline. Edit its text and options afterwards with get_clip and set_param. |
| `transcribe` | yes | **Transcribe.** Premiere's own speech to text (Speech to Text, on this machine). transcribe a clip item (language code from languages), then get its words with start/end in s; pass clip (a timeline clip of that item) to get timeline times too. For captions, use captions after transcribing. import loads a transcript JSON (Adobe's format) onto the item. |
| `captions` | yes | **Captions.** Writes captions (SRT or WebVTT) from a timeline clip's transcript (run transcribe first): clean verbatim by default (no um / uh, stutters or restarts), cues of 1-2 balanced lines, split at sentence ends, pauses, clauses and length, at most 20 characters a second, timed to the words on the sequence's timeline. Premiere's API can't add captions itself: the user drags the file onto the timeline at 00:00 (or imports it), which makes an editable caption track. Returns the file, the cue count and the first cues. |
| `titles` | yes | **Titles and burned-in captions.** Text on the picture with any words, font, size and colour (any script, with a font that has it): titles from lines, or captions from a clip's transcript (run transcribe first; cues as the captions tool makes them, sized to the frame). Premiere's API can't set a title's text, so this writes them as an FCP XML that Premiere imports as native text graphics in a new sequence, nested on a new track above everything (place false: only the sequence). Text is centred; the user can still edit it in Premiere. Returns the sequence's item id, the placed clip and the lines. |

### Look and deliver

| Tool | Changes the project | What it does |
|---|---|---|
| `preview_frame` | no | **Preview frames.** PNG frames of a sequence as rendered, at one or several timeline times (default: the playhead), to check framing, text and cuts. Several times come back as one tiled image (left to right, then down; sheet: false for one image each), far cheaper than separate frames. |
| `source_monitor` | yes | **Source Monitor.** Opens a project item or a file in the Source Monitor, moves its playhead, plays it, or closes it; returns what is open and where. |
| `export_sequence` | yes | **Export sequence.** Renders a sequence to a file with an export preset (.epr, find_presets kind export: e.g. H264 Match Source). now: Premiere renders it and the call waits, then the file is checked (ffmpeg): black, frozen or silent stretches, loudness, length against the sequence. deliver also writes a ready-to-post H.264 MP4 at loudness LUFS (-14 for social) next to it. queue: sends it to Media Encoder's queue and returns (start_queue starts encoding; check_export the file when it's done). |
| `check_export` | no | **Check export.** Checks a rendered file (an export, a Media Encoder job, any video or audio) the way an editor would scrub it, without images: black, frozen and silent stretches, integrated loudness and true peak, loudness per second, and its length against expected. Plain-words issues first. Needs ffmpeg. |
| `encode` | yes | **Encode in Media Encoder.** Queues a file or a project item in Adobe Media Encoder with an .epr preset (optionally only in..out of a file), and starts the queue unless start is false. Returns when queued; the file appears when AME is done. |
| `export_timeline` | yes | **Export timeline.** Writes a sequence as an edit decision file for another app: AAF (Pro Tools, Avid), Final Cut Pro XML, or OpenTimelineIO. |
| `watch_events` | no | **Watch events.** Premiere events: project opened / closed / changed / activated / Project panel selection, sequence activated / closed / selection, render queued / progress / done / error (Media Encoder), import and export finished. start begins collecting and returns at once (run an export or encode, then read with the watch_id); listen waits seconds for what the user does by hand (it holds other tools back meanwhile). |
