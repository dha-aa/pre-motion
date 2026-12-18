#!/usr/bin/env bash
# Installs pre-motion (macOS): builds the server and the plugin, checks the build, packages the plugin (.ccx) and
# registers the server with Claude Desktop and Claude Code.
#   1. npm install && npm run build
#   2. node scripts/check.ts                 (the server starts; ffmpeg / ffprobe found)
#   3. npm run package                       (dist/pre-motion-<version>.ccx)
#   4. node scripts/register.ts              (PRE_MOTION_REGISTER=0 skips it)
#   5. PRE_MOTION_MEDIA_INTELLIGENCE=off: node scripts/media-intelligence.ts off (Premiere closed)
#   6. --install-plugin: install the .ccx with Adobe's Unified Plugin Installer Agent (otherwise: steps printed)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

if [ "$(uname)" != "Darwin" ]; then echo "This installer is for macOS. Elsewhere: npm install && npm run build, then see docs/setup.md."; exit 1; fi

# Node 22.18+ runs the TypeScript build scripts directly (type stripping)
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  echo "Node.js 22.18 or later is needed (found: $(node --version 2>/dev/null || echo none)). Install it from https://nodejs.org, then run this again."; exit 1
fi
if ! command -v ffmpeg >/dev/null; then echo "Note: ffmpeg not found (brew install ffmpeg): beat_markers, reframe and export checks need it."; fi

(cd "$HERE" && npm install && npm run build)
node "$HERE/scripts/check.ts"
(cd "$HERE" && npm run package)
VERSION="$(node -p 'require(process.argv[1]).version' "$HERE/package.json")"
CCX="$HERE/dist/pre-motion-$VERSION.ccx"

echo
node "$HERE/scripts/register.ts"

# Premiere's Media Intelligence (visual search) analyses imported media in the background and meanwhile refuses
# scripted changes for 4-30 s at a time; pre-motion waits that out. PRE_MOTION_MEDIA_INTELLIGENCE=off turns it off
# (Premiere must be closed); by default it stays as the user set it.
if [ "${PRE_MOTION_MEDIA_INTELLIGENCE:-}" = "off" ]; then
  echo
  node "$HERE/scripts/media-intelligence.ts" off --if-closed
fi

UPIA="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"
if [ "${1:-}" = "--install-plugin" ]; then
  if [ -x "$UPIA" ]; then
    echo; echo "Installing the plugin with Adobe's plugin installer..."
    "$UPIA" --install "$CCX" || echo "The installer refused it (unsigned plugins may be): load it with UXP Developer Tools instead (below)."
  else
    echo "Adobe's plugin installer was not found: load the plugin with UXP Developer Tools (below)."
  fi
fi

cat <<EOF

Done. The plugin, packaged: $CCX

Load the plugin in Premiere Pro 2026 / 2027 (once):
  1. Premiere: Settings > Plugins > Enable developer mode, then restart Premiere.
  2. Adobe UXP Developer Tools: Add Plugin > $HERE/plugin/manifest.json > Load
     (or double-click the .ccx, or run this installer with --install-plugin).
  3. Premiere: Window > UXP Plugins > Pre Motion, and keep the panel open.
Then: node "$HERE/scripts/check.ts" --premiere says what, if anything, is still missing.
Other MCP clients: run node "$HERE/dist/index.js" as a stdio server.
EOF
