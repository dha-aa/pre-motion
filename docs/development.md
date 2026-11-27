# Development

## How it fits together

```
MCP client --stdio--> server (src/, Node) <--WebSocket 127.0.0.1 + token-- UXP plugin in Premiere (plugin/)
```

- **Server** (`src/`): one tool per job. A *bridged* tool validates its arguments (zod, every schema strict), checks
  paths against `PRE_MOTION_ALLOWED_DIRS`, and forwards to the plugin command of the same name. A *server* tool
  (guide, batch, review_edit, the editing crafts, export checks) works on the server and calls plugin commands.
- **Plugin** (`plugin-src/`, built into `plugin/js/main.js`): the commands, run one at a time. Every change goes
  through `commit` (one undo step, made inside `project.lockedAccess`); reads and requests go to Premiere one at a
  time (`inOrder`).
- **Bridge**: each server writes `~/.pre-motion/bridges/<pid>.json` (port, token); the plugin checks that folder every
  2 s and connects to every server it finds, so several Claude sessions can share one Premiere.

File by file: `CLAUDE.md` (Layout). Premiere's behaviour found live, which the code and the fake rely on:
`CLAUDE.md` (the quirk sections).

## Adding a tool

1. A schema in `src/tools/<group>.ts` (`r.bridged` or `r.tool`), its description written for the model.
2. A bridged tool: a command of the same name in `plugin-src/` (`commands.<name> = async (a) => ...`); changes
   through `commit`, reads one at a time.
3. A row in `TOOL_MAP` (`src/guide.ts`) and, where it helps, an example call in a topic (checked against the schema).
4. Tests: the command against the fake (`test/plugin.test.ts`), the tool end to end (`test/e2e.test.ts`,
   `EXPECTED_TOOLS`), and a live check (`test/live/run.ts`) when it edits.
5. The README's tool table (a test compares it with the server's tools) and a CHANGELOG line.

## Tests

- `npm test`: unit tests, the plugin in a vm against `test/fake-ppro.ts`, the built server over stdio with the real
  plugin over a real WebSocket, static checks (versions, strict schemas, plugin commands, docs). Tests that need
  ffmpeg skip without it.
- `npm run test:live`: the live checks against real Premiere, in a throwaway project it closes without saving. Run
  after changing `plugin-src/` and before a release. It needs the panel open and connected, ffmpeg, and macOS (`say`)
  for the spoken take.
- When real Premiere behaves differently from the fake, fix the fake first, then the code, and check the fix with a
  mutation (the test must fail without it).

## Releasing

One version in `package.json`, `plugin/manifest.json` and `PLUGIN_VERSION` (`plugin-src/core.ts`; a static test
compares them). Add a CHANGELOG entry, run `npm test` and `npm run test:live`, commit, and package the plugin
(`npm run package`).
