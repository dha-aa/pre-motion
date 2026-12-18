# Changing pre-motion: the rules

These rules are strict. Each one exists because breaking it once cost failed edits in real sessions, a crashed
Premiere, a half-done edit on someone's timeline or a red CI run; the incident is noted under the rule. Do not relax
a rule without a better fix for its incident. The rules code can check are tests (`test/rules.test.ts`, named by the
numbers here): when one fails, read the rule before touching the test. How-to material is in
[docs/development.md](docs/development.md), Premiere's behaviour in `CLAUDE.md` (the quirks sections).

**Before anything else:** read `CLAUDE.md` (layout and Premiere's quirks), the code you are changing, and search for
an existing tool or option before adding one.

## 1. Design: what to build

1. **General tools, not use-case tools.** A new capability is an option on an existing tool or one general tool,
   never a tool per scenario. Ask: does this work for cases nobody mentioned yet?
2. **Measure before and after.** A change made to fix failures or cost names its numbers: the error rate or the
   characters a result, from real sessions (`npm run usage-report`, `--since` the release) or a live run, before and
   after. *Incident: a day of
   "fixes" for refusals that were Premiere's Media Intelligence and another plugin; measuring each kind of edit
   alone found both in minutes.*
3. **Results stay lean.** Return ids and what changed, never whole objects; leave out defaults; say a thing once
   (a rule's fix once, not per issue). Compare with ae-motion's results for the same kind of call. *Incident:
   place_clip averaged 3.6k characters a result (ae-motion's add_layer 41) because edits listed every clip on their
   tracks; review_edit repeated the same fix sentence per issue.*
4. **Tool definitions stay lean too.** They go to the model with every request. Describe an argument when its name
   and type don't say it (unit, default, meaning), in a few words; never repeat the schema (enums, ranges) in prose.
   Rarely used tools go in `MORE` (`src/visibility.ts`): other clients load them on request.
5. **Destructive results say what went**, and an error after part of a call says what was already done (`steps` in
   the craft tools, the count of changes in the plugin). *Incident: remove_silence deleted the take, then failed
   laying it back; the error had to say so for anyone to fix it.*
6. **Never change the user's settings by default.** Turning a Premiere setting off is opt-in and says what it costs.
   *Incident: Media Intelligence was nearly switched off by the installer; the user relies on its visual search.*
7. **Remove features cleanly**: the tool, its registration, schema, plugin command, tests, docs, guide row and
   `EXPECTED_TOOLS` all go.

## 2. Plugin code (`plugin-src/`, runs in Premiere)

1. **Every change goes through `commit(p, name, make, refresh?)`**: actions built inside `project.lockedAccess`,
   one undo step. Only `delete_clips` and `insert_mogrt` call `lockedAccess` themselves (static test).
2. **A command that commits more than once refreshes its objects on every commit after the first** (commit's 4th
   argument looks the clip, component, parameter or marker up again before a retry). An object Premiere called "no
   longer valid" stays invalid: retrying with it fails every time. *Incident: set_param keyframes failed 91 of 201
   real calls, place_clip with a range 13 of 27, each after its first commit.* (test)
3. **Read-only commands never change the project**, not even for a moment. (test)
4. **Edits return only what they changed**: `snapshot(seq, tracks)` before the first commit, then
   `changed(seq, tracks, extra, before, touched)`. Clip ids are positions: never keep track items or ids across
   calls. (test)
5. **Waits go through `pause(ms, on)`**, never a bare timer: a call the server gave up on stops there, and the
   result can say what it waited on. *Incident: a timed-out command kept retrying and held the queue; runs of 11
   timeouts, reads answered after two minutes.* (test)
6. **One Premiere request at a time** (`inOrder`, never `Promise.all`). *Incident: Premiere 27 crashed in its
   scripting layer with many requests in flight.* Every request is load: read only what the result needs. (test)
7. **Errors are `fail(code, message, hint)`** with a hint that says what to do next; never a plain `Error`. (test)
8. **Premiere's quirks are rules here.** Before using an API: its entry in `CLAUDE.md` and `uxp_docs`. The ones that
   cost most:
   - Setting a project item's in/out makes Premiere refuse changes for 4-30 s: place source ranges with
     `placeRange` (place past the end, trim, move), never through the item's in/out when the span is empty.
   - A move onto other clips overlaps them on the track (no overwrite): trim first, move into empty space.
   - Only one transition change per transaction is applied; keyframes need three transactions.
   - Times on the timeline snap with `tickAt`; source points move by whole frames in ticks.
   - Constants by name (`constant(group, name)`), never numbers.
9. **Exact, reviewed edits.** No regex or loop-driven rewrites across a file without reading the diff before
   building. *Incident: an automated edit misplaced a closing bracket inside a commit call; the typecheck caught
   it, a looser file would not have.*

## 3. Server code (`src/`)

1. **Register through `ToolRegistry`** (`bridged` / `tool`): strict schemas (static test), annotations, size cap,
   token meter, one error format. Set `readOnly`, `destructive`, `openWorld` truthfully: read-only tools never wait
   for Premiere, the rest wait until it accepts changes.
2. **Nothing writes to stdout**: it is the protocol stream. Use stderr. (test)
3. **Every path argument is checked** with `assertAllowed`; files the server writes go in its own folders
   (`~/.pre-motion/...`) or where the user pointed.
4. **Wait for conditions, never for a fixed time**: poll until a file exists and stops growing, or a status says
   so, with a deadline. (test)
5. **Background work never fails a call** (the update check, Media Intelligence's note): a failure is an answer
   ("unknown"), with a short timeout.
6. **Server tools that edit in several calls** (remove_silence, cut_to_beat, titles) say what was already done when
   a later step fails.

## 4. Tests

1. **Every behaviour change gets a test; a bug fix gets a test that fails without the fix** (check it: revert the
   fix, see it fail).
2. **The fake models the Premiere behaviour you hit.** When live Premiere differs from `test/fake-ppro.ts`, fix the
   fake first (so the test fails), then the code, then add the quirk to `CLAUDE.md`. *Incident: the fake let a
   refused object succeed on retry, so the stale-object bug passed every test for weeks.*
3. **No fixed sleeps in tests.** Poll for the condition; failing checks print what they saw.
4. **Tests touch nothing of the user's**: temp folders, `PRE_MOTION_*` overrides for every folder the code writes
   (titles, update cache, busy flag), `PRE_MOTION_PREMIERE_PREFS=0` and `PRE_MOTION_UPDATE_CHECK=0` for servers
   they start. *Incident: the titles test first wrote into the real `~/.pre-motion/titles`.*
5. **`npm run typecheck` and `npm test` pass before every commit.** A green `npm test` doesn't prove a plugin change
   works in Premiere: section 5 does.

## 5. Verify in real Premiere (any change to `plugin-src/`)

1. `npm run build`, then UXP Developer Tools > Reload, and `node scripts/check.ts --premiere` must say "plugin up to
   date" (Premiere otherwise runs the old build and every result says so).
2. **A run that has to mean something starts clean**: Premiere restarted, no other plugin editing the timeline
   (an auto-ripple panel moves clips under pre-motion's edits), and Media Intelligence's state known
   (`npm run media-intelligence status`). *Incident: one day's live runs swung from 14 to 24 of 24 under "the same"
   conditions; Premiere had run dozens of suites and crashed four times. Measured after: the same refusal test was
   refused 22 of 24 times in that Premiere, 7 of 24 after a restart.*
3. `npm run test:live` (a throwaway project; the open project stays untouched). When you add a quirk to the fake,
   add a live check for it. Anything visual: `preview_frame` and measure the pixels (as the titles checks do).
4. Say in the commit or pull request what was verified live and what was not.

## 6. Documentation, in the same change

`CHANGELOG.md` under `## Unreleased` (for users: what changed and why it matters), `CLAUDE.md` (layout, rules,
quirks found live), the README's tool table and settings table (tests check both), `npm run docs` for
`docs/tools.md` (a test fails when it is stale), and the guide (`src/guide.ts`) when a tool's use changes: its
example calls are checked against the schemas.

## 7. Releases

One version in `package.json`, `plugin/manifest.json` and `PLUGIN_VERSION` (static test). A release is the
`## Unreleased` section renamed to the version with its date, then a `vX.Y.Z` tag pushed: the update check and
`npm run update` only see tags, never `main`.

## Before a commit

- [ ] `npm run typecheck` and `npm test` pass.
- [ ] A bug fix has a test that fails without it; the fake models what Premiere did.
- [ ] Plugin changed: reloaded, `check.ts --premiere` up to date, `npm run test:live` in a clean Premiere, results
      noted.
- [ ] Results and definitions stay lean (section 1.3, 1.4); a fix for failures or cost names its numbers (1.2).
- [ ] CHANGELOG, CLAUDE.md, README tables, `npm run docs` where they apply.
