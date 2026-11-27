# Installing pre-motion (for AI agents)

Steps an agent can run, and the ones only the user can do in Premiere. macOS; Node 22.18+.

1. Check Node: `node --version` must be 22.18 or later. If not, ask the user to install it from https://nodejs.org.
2. Optional but recommended: `brew install ffmpeg` (beat_markers, reframe, export checks and delivery need it).
3. From the repository folder:

   ```bash
   ./scripts/install.sh
   ```

   It builds, checks that the server starts, packages the plugin and registers the server with Claude Desktop and
   Claude Code (user scope). Ask the user before running it if they may not want that registration; with
   `PRE_MOTION_REGISTER=0` it is skipped. Read its output: each step says what it did or what to do by hand.
4. The user, in Premiere (an agent can't do these):
   1. **Settings > Plugins > Enable developer mode**, then restart Premiere. Each Premiere version has its own
      setting: after installing a new Premiere (2026 to 2027) it is off again.
   2. **Adobe UXP Developer Tools**: **Add Plugin** > `plugin/manifest.json` > **Load**; accept the file access
      prompt. If it says "No applications are connected to the service", step 1 isn't done (or Premiere wasn't
      restarted).
   3. **Window > UXP Plugins > Pre Motion**, and keep the panel open.
5. Check: `node scripts/check.ts --premiere`. It names whatever is still missing.
6. In a new Claude Code session (or `/mcp` > pre-motion > Reconnect), the pre-motion tools are there. Start with the
   `guide` tool.

Updating: `git pull`, then `./scripts/install.sh` again, then **Unload** and **Load** the plugin in UXP Developer
Tools (Reload sometimes keeps the old build; the server warns while Premiere runs an older one).
