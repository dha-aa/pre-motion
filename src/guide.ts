// What a model needs to use every tool well, served by the guide tool (src/tools/meta.ts) to any client.
//
// Why a tool: Claude Code defers MCP tool definitions, so a model sees only the tool names until it loads one, and
// it cuts the server instructions at 4,096 characters. A tool every client can call is the one place a model can
// always read which tool does what.
//
// test/guide.test.ts keeps it true: TOOL_MAP names exactly the registered tools, and every example line (two
// spaces, a tool name, its JSON arguments) passes that tool's real schema, batch steps through batch's pre-check.

/**
 * How to make the edit look professional: the rules a senior editor works by, in the server instructions (every
 * client gets them) and the guide's design topic. Sizes are relative to the frame's short side, so they hold for
 * landscape, vertical and square sequences.
 */
export const EDIT_RULES = [
  "Work like a senior editor. S = the sequence's short side.",
  "- Format: 16:9 for screens and YouTube, 9:16 (1080x1920) for Reels/TikTok/Shorts, square or 4:5 for feeds. Vertical: main content in the middle 60% of the height, no text in the top 10% or bottom 20% (app UI).",
  "- Cutting: open strong (social: a hook in the first 1-2 s); cut on action or the beat (beat_markers, cut_to_beat); shots at least about 1.5 s, longer with text; vary lengths; trim dead air and pauses (remove_silence); b-roll or a punch-in over jump cuts; mostly hard cuts, transitions only where the scene or time changes, 0.3-0.7 s.",
  "- Framing: fill the frame unless letterboxing is asked (reframe); scale footage at most about 120%; for vertical from landscape, scale to fill the height with the subject centred. Holds never freeze: a slow push (animate push_in, 3-6%) on stills and long shots.",
  "- Text: titles 10-18% of S, captions 4.5-6% of S, 1-2 short lines timed to the speech, high contrast, in the safe area; copy text exactly as given.",
  "- Sound: dialogue first; music under voice about 12-18 dB lower (duck_music); fade music out at the end; social delivery around -14 LUFS (export_sequence deliver).",
].join("\n");

/** Every tool, by area, with what it is for (and what it is not for, where tools are easy to mix up). */
export const TOOL_MAP: [area: string, rows: [tool: string, use: string][]][] = [
  ["Start and server", [
    ["guide", "this map, and how-tos with checked example calls by topic (no Premiere needed)"],
    ["get_project", "the project's sequences and bin tree with ids: call it first"],
    ["batch", 'several steps in one call; name a step with as and pass "$name.path" (or "$2.path") from its result'],
    ["load_tools", "list the tools your client doesn't list yet (named in the instructions)"],
    ["uxp_docs", "Adobe's Premiere UXP reference, before writing run_script code"],
    ["check_for_updates", "is a newer pre-motion release out (get_project says so by itself once a session)"],
    ["run_script", "raw UXP JavaScript; last resort when no tool covers it, off unless PRE_MOTION_ALLOW_SCRIPT=1"],
  ]],
  ["Project and media", [
    ["import_media", "import files into a bin; returns the new items"],
    ["create_bin", "a bin, or a search bin"],
    ["edit_item", "rename, move, label or delete a project item (sequences too)"],
    ["get_item", "one item in full: path, duration, offline, proxy, interpretation, transcript, markers, XMP"],
    ["edit_media", "subclip, relink, proxy, offline, refresh, interpret fps / pixel aspect / alpha, scale to frame, LUT"],
    ["open_project", "open a .prproj"],
    ["new_project", "create a .prproj"],
    ["save_project", "save, or save as"],
    ["close_project", "close the active project (only the one at path)"],
    ["import_from", "sequences from another .prproj, or After Effects comps"],
    ["find_presets", "installed export (.epr), sequence (.sqpreset) and .mogrt files (never guess a path)"],
    ["metadata", "XMP, project metadata, metadata columns, media cache, content credentials"],
    ["properties", "named values stored in the project or a sequence (notes, state)"],
    ["app_settings", "preferences, scratch disks, ingest"],
  ]],
  ["Sequences", [
    ["get_sequence", "settings, tracks with clips (ids V1.2), transitions, markers: read before editing"],
    ["create_sequence", "new sequence from clips, a preset or empty; size and fps (1080x1920 vertical)"],
    ["set_sequence", "activate, rename, size / fps, in / out, work area, playhead"],
    ["duplicate_sequence", "copy a sequence (keep a version before a big change)"],
    ["subsequence", "a new sequence from a time range"],
    ["set_track", "rename, mute / hide a track"],
    ["add_marker", "a marker on a sequence or a source clip (chapters too)"],
    ["edit_marker", "change, move or delete a marker"],
    ["selection", "read or set the timeline selection"],
  ]],
  ["Cutting", [
    ["place_clip", "put an item (or only its in..out range) on the timeline: overwrite or insert"],
    ["set_clip", "move, trim (end; source in / out), rename, enable / disable clips"],
    ["duplicate_clip", "copy a clip with its effects to another time or track"],
    ["delete_clips", "remove clips; ripple closes the gaps"],
    ["split_clip", "razor at a time, on all tracks or some; each part keeps its effects and keyframes"],
    ["remove_silence", "cut pauses and um / uh out of a spoken take by its transcript, close the gap; punch_in hides the jump cuts"],
    ["cut_to_beat", "lay shots back to back with every cut on a beat (Beat markers or given times)"],
    ["detect_scenes", "Premiere's Scene Edit Detection: cut, mark or subclip at shot changes"],
    ["transition", "add or remove a video transition at clip starts / ends (default Cross Dissolve)"],
    ["review_edit", "critique the cut without rendering: gaps, flash frames, jump cuts, rhythm, scale, frozen stills, music ducking: run after each pass"],
  ]],
  ["Sound and music", [
    ["duck_music", "lower music under speech (transcript word timings or the dialogue clips), fade in / out"],
    ["beat_markers", "find a music clip's tempo and beats (ffmpeg) and mark them on the sequence"],
  ]],
  ["Effects, motion and colour", [
    ["list_effects", "installed video effects, audio effects and transitions (never guess a match name)"],
    ["get_clip", "a clip's effects and parameters with values and keyframe times"],
    ["apply_effect", "add an effect to clips"],
    ["remove_effect", "remove an effect from clips"],
    ["animate", "a ready-made move on clips: push_in, pull_out, ken_burns, drift, punch_in, fades, pop, slides"],
    ["reframe", "fit clips to the frame by their real size (landscape into vertical), the subject centred"],
    ["set_param", "a value or keyframes on any one parameter (custom moves, levels, effects)"],
    ["edit_keyframes", "list, delete or re-ease one parameter's keyframes"],
    ["grade", "Lumetri Color by name (exposure, temperature, saturation...) on several clips; reads too"],
    ["measure_frames", "scope numbers of rendered frames (exposure, white balance, saturation); what each clip needs to match a reference"],
  ]],
  ["Titles, speech and captions", [
    ["insert_mogrt", "a motion graphics template (title, lower third) on the timeline"],
    ["transcribe", "Premiere's Speech to Text, then the words with times (timeline times with clip)"],
    ["captions", "an SRT / WebVTT file from a transcript, for the user to drag onto the timeline"],
    ["titles", "text on the picture with any words, font, size, colour: titles from lines, burned-in captions from a transcript"],
  ]],
  ["Look and deliver", [
    ["preview_frame", "see frames: several times in one call come back as one tiled image"],
    ["source_monitor", "open, seek or play an item in the Source Monitor"],
    ["export_sequence", "render the sequence with an .epr preset (now, or queued in Media Encoder); now checks the file, deliver makes a -14 LUFS MP4"],
    ["check_export", "scrub a rendered file without images: black, frozen, silent stretches, loudness, length"],
    ["encode", "queue a file or item in Media Encoder"],
    ["export_timeline", "AAF, FCP XML or OTIO for another app"],
    ["watch_events", "Premiere's events (render progress, export done, selection)"],
  ]],
];

/** How-to topics, beside tools (the map) and design (EDIT_RULES). Lines of two spaces + tool + JSON are example calls. */
const HOWTO = {
  workflow: [
    "Edit loop:",
    "1. get_project for the ids of sequences and items (never invent one). New media: import_media, whose result has the item ids.",
    '  import_media {"paths":["/absolute/path/interview.mp4","/absolute/path/broll.mp4","/absolute/path/music.wav"]}',
    "2. Build in one batch. Name steps with as and refer to their results as \"$name.path\":",
    '  batch {"steps":[{"tool":"import_media","as":"imp","args":{"paths":["/absolute/path/a.mp4","/absolute/path/b.mp4"]}},{"tool":"create_sequence","args":{"name":"Cut 1","item_ids":["$imp.items.0.id","$imp.items.1.id"]}}]}',
    "3. get_sequence for the clip ids (V1.2 = track V1, 2nd clip). They are positions: every edit returns the clips it changed, moved (ids that shifted) and each track's count; use those ids, never older ones.",
    '  get_sequence {"tracks":["V1","A1"]}',
    "4. review_edit (no image, cheap) and fix every warning:",
    "  review_edit {}",
    "5. preview_frame with several times in one call (one tiled image):",
    '  preview_frame {"times":[1,4,8,12,16,20]}',
    "6. Save. Export only when the user asks (export_sequence with a preset from find_presets).",
    "Rules:",
    "- Results already show the outcome (the clips changed and ids moved, values read back): do not re-read to confirm.",
    "- Unknown argument keys are rejected. An error is {error: {code, message, hint}}: do what the hint says instead of sending the same call again.",
    "- Each call is one undo step in Premiere (each batch step too).",
    "- batch: up to 50 steps, all checked before any runs; it stops at the first error (earlier steps stay done). defaults sends shared arguments once, per tool:",
    '  batch {"defaults":{"transition":{"duration":0.4}},"steps":[{"tool":"transition","args":{"clips":["V1.3"]}},{"tool":"transition","args":{"clips":["V1.7"],"at":"start"}}]}',
    '- Text that starts with $ is written "$$" in a batch ("$$99").',
    "- Keep a version before a big change: duplicate_sequence.",
  ],
  cutting: [
    "- Lay clips down: place_clip at a time (overwrite, or insert to push later clips right); in / out take only part of the source (s from the media start):",
    '  place_clip {"item_id":"101","time":0,"in":12.5,"out":17}',
    '  place_clip {"item_id":"102","time":4.5,"video_track":"V2","in":3,"out":6}',
    "- Trim: set_clip in trims the head (the start moves, the end stays), out or end trims the tail; start / shift move. Several clips in one call are one undo step:",
    '  set_clip {"clips":["V1.2"],"in":14}',
    '  set_clip {"clips":["V1.3","A1.3"],"shift":-1.5}',
    "- Remove: delete_clips; ripple closes the gap. Linked audio goes only when listed:",
    '  delete_clips {"clips":["V1.4","A1.4"],"ripple":true}',
    "- Dead air, pauses, um / uh: transcribe the take, then remove_silence (dry_run first shows the plan). It rebuilds the take from the kept ranges and closes the gap; effects on it are not carried over, so grade after. punch_in alternates the framing to hide the jump cuts:",
    '  remove_silence {"clip":"V1.1","dry_run":true}',
    '  remove_silence {"clip":"V1.1","min_pause":0.4,"punch_in":10}',
    "- Cut to the music: beat_markers on the music (every 2 or 4 cuts on bars), then cut_to_beat the shots in order (it refuses when other clips are in the way):",
    '  beat_markers {"clip":"A2.1","every":2}',
    '  cut_to_beat {"clips":["V1.1","V1.2","V1.3","V1.4"],"min_length":1.2}',
    "- Jump cuts (two pieces of one take back to back): cover the cut with b-roll on V2, or punch in on the second piece by about 10-15%. Vertical from 1080p footage is already at about 178% (reframe): a punch-in on top softens it (review_edit flags it), so cover with b-roll there:",
    '  set_param {"clip":"V1.5","effect":"Motion","param":"Scale","value":112}',
    "- Shot changes in long footage: detect_scenes (cut, markers or subclips); it runs in the background.",
    '  detect_scenes {"clips":["V1.1"],"action":"markers"}',
    "- Transitions: mostly hard cuts; a Cross Dissolve 0.3-0.7 s where the scene or time changes. Between two clips it spans the cut:",
    '  transition {"clips":["V1.3"],"at":"end","duration":0.5}',
    "- Beats and cut points from the user: add_marker, then cut to them.",
    '  add_marker {"time":8.2,"name":"Drop","color":"red"}',
    "- Then review_edit: black gaps, sub-frame seams, flash frames, jump cuts, shots too short or all the same length.",
  ],
  motion: [
    "Motion is on every video clip: Position [x,y] normalised to the frame (0.5,0.5 = centre), Scale %, Rotation degrees, Anchor Point; Opacity 0-100. Keyframe times are on the timeline in s.",
    "- Ready-made moves: animate, keyed from each clip's current values. Holds (push_in, pull_out, ken_burns, drift) run linear over the clip so they never stop; fades, pop and slides are eased:",
    '  animate {"clips":["V1.3","V1.6"],"move":"push_in","amount":5}',
    '  animate {"clips":["V1.4"],"move":"ken_burns","direction":"left"}',
    '  animate {"clips":["V2.1"],"move":"fade","duration":0.4}',
    "- A move replaces the keys of what it sets: push (Scale) and fade (Opacity) combine; push and punch_in don't.",
    "- Vertical from landscape, or any size mismatch: reframe, by the clips' real picture size; focus [x,y] keeps the subject centred:",
    '  reframe {"focus":[0.4,0.45]}',
    "- Custom keyframes on one parameter: set_param (a title's Opacity: a dip to black on an upper track blacks out the whole frame):",
    '  set_param {"clip":"V2.1","effect":"Opacity","param":"Opacity","keyframes":[{"time":2,"value":0},{"time":2.4,"value":100},{"time":5.6,"value":100},{"time":6,"value":0}]}',
    "- Blend modes by name on Opacity's Blend Mode (screen for light leaks, multiply for textures):",
    '  set_param {"clip":"V3.1","effect":"Opacity","param":"Blend Mode","value":"screen"}',
    "- Effects: list_effects for the name, apply_effect, then get_clip for its parameters and set_param:",
    '  list_effects {"query":"blur"}',
    '  apply_effect {"clips":["V1.2"],"effect":"AE.ADBE Gaussian Blur 2"}',
    "- Change existing keys: edit_keyframes (list, delete, re-ease):",
    '  edit_keyframes {"clip":"V1.3","effect":"Motion","param":"Scale","ease":"bezier"}',
  ],
  color: [
    "- Measure first (numbers, no images): measure_frames per clip; with reference, match says what each clip needs:",
    '  measure_frames {"clips":["V1.1","V1.2","V1.3"],"reference":"V1.1"}',
    "- Then grade by name (exposure in stops, temperature + warmer, tint + magenta, saturation 100 = unchanged). The same settings on several clips is a shared look, one undo step:",
    '  grade {"clips":["V1.2"],"settings":{"exposure":0.4,"temperature":-6}}',
    '  grade {"clips":["V1.1","V1.2","V1.3"],"settings":{"contrast":12,"vibrance":10,"vignette":-1.2}}',
    "- Read a grade (short): grade without settings. reset: true puts the other settings back to defaults.",
    '  grade {"clips":["V1.2"]}',
    "- Region: measure only the part that should match (a face, the sky) with region [x,y,w,h] 0-1. Shots of different things differ naturally: treat match as a starting point, then measure again.",
    "- Creative Sharpen below 0 blurs heavily; don't use it to soften.",
  ],
  audio: [
    "Volume Level is in dB (0 = unchanged).",
    "- Duck music under speech: duck_music. It finds the speech (transcripts' word timings, else the dialogue clips), dips amount dB from attack s before each line to release s after, and fades the end. Music is guessed like review_edit does; pass music when it isn't:",
    "  duck_music {}",
    '  duck_music {"music":["A2.1"],"amount":-18,"fade_in":1,"fade_out":3}',
    "- Beats for cutting: beat_markers (tempo and beat markers from the file, ffmpeg); then cut_to_beat (topic cutting).",
    '  beat_markers {"clip":"A2.1","every":4}',
    "- Custom level changes: set_param Volume Level keyframes (dB):",
    '  set_param {"clip":"A2.1","effect":"Volume","param":"Level","keyframes":[{"time":28,"value":0},{"time":30,"value":-60}]}',
    "- A constant level (removes its keyframes):",
    '  set_param {"clip":"A1.2","effect":"Volume","param":"Level","value":-3}',
    "- Audio effects by display name (list_effects kind audio):",
    '  list_effects {"kind":"audio","query":"vocal"}',
    '  apply_effect {"clips":["A1.1"],"effect":"Vocal Enhancer"}',
    "- Mute a track (not in the export): set_track mute.",
    "- review_edit flags music not ducked under dialogue, music that stops dead, boosted levels. It guesses music tracks from audio-only files; pass music_tracks when it guessed wrong:",
    '  review_edit {"music_tracks":["A2"]}',
  ],
  speech: [
    "- Speech to Text runs in Premiere (a few seconds). Language codes: transcribe languages.",
    '  transcribe {"action":"transcribe","item_id":"101","language":"en-us"}',
    "- The words with times; clip adds timeline times (for cutting and captions):",
    '  transcribe {"action":"get","item_id":"101","clip":"V1.1"}',
    "- Captions: an SRT or WebVTT file from the clip's transcript, clean verbatim, 1-2 balanced lines. The API can't add captions itself: tell the user to drag the file onto the timeline at 00:00. 32 characters a line for vertical:",
    '  captions {"clip":"V1.1","output":"/absolute/path/captions.srt","max_chars":32}',
    "- Burned-in captions on the picture (social): titles from_clip, sized to the frame, above vertical apps' UI by default:",
    '  titles {"from_clip":"V1.1","size":5}',
    "- Cutting by the transcript: remove_silence (pauses and um / uh out, topic cutting). duck_music uses the transcripts too.",
  ],
  titles: [
    "- Text with any words (the API can't type into a title, so titles writes them as native Premiere text graphics in a nested sequence on a new top track). Size in % of the short side, centred; position top / middle / lower_third / bottom or y (the last line's baseline, 0-1):",
    '  titles {"lines":[{"text":"Five tips for better sleep","start":0,"end":3}],"size":12}',
    '  titles {"lines":[{"text":"Dr. Asha Menon","start":4,"end":8,"position":"lower_third","size":6,"color":[1,0.85,0]}]}',
    "- Any script with a font that has it (PostScript name):",
    '  titles {"lines":[{"text":"മലയാളം","start":0,"end":2}],"font":"NotoSansMalayalam-Bold"}',
    "- Check with preview_frame; move or scale the whole set with set_param on the placed clip (Motion Position / Scale).",
    "- Titles and lower thirds: a .mogrt from find_presets kind mogrt, on V2 or above:",
    '  find_presets {"kind":"mogrt","query":"lower third"}',
    '  insert_mogrt {"path":"/absolute/path/Lower Third.mogrt","time":3,"video_track":"V2"}',
    "- Its options: get_clip, then set_param by parameter name. Premiere before 27.0 can't set a graphic's text through the API (set_param says so), and many stock .mogrt files expose no text parameter: say so to the user rather than retrying.",
    "- Fade titles with Opacity keyframes (topic motion), never a dip to black on their track.",
    "- Keep titles inside the safe area: on vertical, not in the top 10% or bottom 20%.",
  ],
  deliver: [
    "- Look: preview_frame, several times in one call (one tiled image; sheet false for separate images):",
    '  preview_frame {"times":[0.5,3,6,9],"width":480}',
    "- Export only when the user asks. Presets: find_presets kind export (never guess a path). now renders and waits, then checks the file (black, frozen, silent stretches, loudness, length); queue hands it to Media Encoder:",
    '  find_presets {"kind":"export","query":"h264 match source"}',
    '  export_sequence {"output":"/absolute/path/final.mp4","preset":"/absolute/path/Match Source - High bitrate.epr"}',
    "- For posting: deliver adds a ready-to-post H.264 MP4 at the loudness target (-14 LUFS social, -16 podcasts, -23 broadcast) next to the export, and the check runs on it:",
    '  export_sequence {"output":"/absolute/path/final.mov","preset":"/absolute/path/Match Source - High bitrate.epr","deliver":true}',
    "- Read the check and fix what it finds in the edit (review_edit, preview_frame at those times), then export again. A queued or encoded file: check_export when it exists.",
    '  check_export {"path":"/absolute/path/final.mp4","expected":42.5}',
    "- Part of the sequence: set_sequence in / out, then export_sequence range in_out.",
    "- To another app: export_timeline (aaf for Pro Tools / Avid, fcpxml, otio).",
    '  export_timeline {"format":"fcpxml","output":"/absolute/path/cut.xml"}',
    "- Media Encoder events while it works: watch_events start, then read with the watch_id.",
  ],
} as const;

/** Every topic the guide tool serves, in the order it lists them. */
export const TOPICS = ["tools", "workflow", "design", "cutting", "motion", "color", "audio", "speech", "titles", "deliver"] as const;
export type Topic = (typeof TOPICS)[number];

/** What each topic covers, for the tools map's header. */
const ABOUT: Record<Exclude<Topic, "tools">, string> = {
  workflow: "edit loop, batch, review",
  design: "the editing rules",
  cutting: "placing, trimming, dead air, cutting to the beat, jump cuts, transitions",
  motion: "ready-made moves, reframing, keyframes, effects",
  color: "measuring and grading",
  audio: "ducking, beats, levels, fades",
  speech: "transcripts, captions",
  titles: "graphics templates",
  deliver: "previews, export, checking and delivering the file",
};

function toolsText(): string {
  const head = `Every pre-motion tool by job. Before using an area for the first time, read its topic (several in one call): ${(Object.keys(ABOUT) as (keyof typeof ABOUT)[]).map((t) => `${t} (${ABOUT[t]})`).join("; ")}. Their example calls are checked against the real schemas.`;
  return [head, ...TOOL_MAP.map(([area, rows]) => [`${area}:`, ...rows.map(([t, use]) => `- ${t}: ${use}`)].join("\n"))].join("\n");
}

/** The text of one topic. */
export function topicText(topic: Topic): string {
  if (topic === "tools") return toolsText();
  if (topic === "design") return EDIT_RULES;
  return HOWTO[topic].join("\n");
}

/** The guide tool's reply: the topics asked for, each under a heading. */
export function guideText(topics: readonly Topic[]): string {
  return topics.map((t) => `# ${t}\n${topicText(t)}`).join("\n\n");
}

/** An example call in a topic: two spaces, a tool name, its JSON arguments. */
export const EXAMPLE = /^ {2}([a-z][a-z0-9_]*) (\{.*\})$/;

/** Whether guide has been called in this server process (get_project points to it until then). */
export const guideState = { read: false };
