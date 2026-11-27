# Contributing

The rules are in `CLAUDE.md` (Rules), each from something that went wrong. The ones most often missed:

- Every Premiere change goes through `commit` (one undo step, inside `project.lockedAccess`); the plugin sends
  Premiere one request at a time (no `Promise.all`).
- Clip ids are positions: never keep track items across calls; edits return the changed tracks.
- Results leave out defaults; destructive results say what went; an error after part of a call says what was done.
- A new tool: schema, plugin command, guide map row, tests, README table, CHANGELOG (`docs/development.md`).
- When real Premiere disagrees with `test/fake-ppro.ts`: fix the fake first, then the code; a test that fails
  without the fix. A green `npm test` doesn't prove it works in Premiere: `npm run test:live` does.

Before a pull request: `npm run typecheck`, `npm test`, and `npm run test:live` when `plugin-src/` changed.
