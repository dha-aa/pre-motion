// Updates a pre-motion checkout to the newest release tag (vX.Y.Z), then runs the installer (ported from ae-motion).
// Releases are tags, and the update check (src/update.ts) compares against the newest one, so this checks out that
// tag rather than pulling main, which can hold unreleased work. It leaves the checkout on a detached tag
// (`git switch main` goes back) and refuses to run over local changes (package-lock.json aside: npm rewrites it).
//
//   npm run update [-- --no-install]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { latestTag } from "../src/update.ts";

const repo = new URL("..", import.meta.url).pathname;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (...args: string[]) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

function main(): number {
  if (existsSync(join(repo, ".git"))) {
    // untrimmed: each line starts with two status columns (" M file"), the first may be a space
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: repo, encoding: "utf8" });
    const dirty = status.split("\n").filter(Boolean).map((l) => l.slice(3));
    if (dirty.length === 1 && dirty[0] === "package-lock.json") {
      git("checkout", "--", "package-lock.json");
      dirty.length = 0;
    }
    if (dirty.length) {
      console.error(`Local changes in ${dirty.join(", ")}: commit or stash them first.`);
      return 1;
    }
    console.log("Fetching release tags...");
    try {
      git("fetch", "--tags", "--force", "--quiet");
    } catch (e) {
      console.error("git fetch failed: " + String((e as { stderr?: string }).stderr ?? e).trim());
      return 1;
    }
    const tag = latestTag(git("tag", "--list", "v*").split("\n"));
    if (!tag) {
      console.error("No release tags (vX.Y.Z) yet.");
      return 1;
    }
    if (tryGit("describe", "--tags", "--exact-match", "HEAD") === tag) console.log(`Already on ${tag}.`);
    else {
      const branch = tryGit("symbolic-ref", "--short", "-q", "HEAD");
      git("-c", "advice.detachedHead=false", "checkout", "--quiet", tag);
      console.log(`Checked out ${tag}` + (branch ? ` (was on ${branch}; \`git switch ${branch}\` goes back).` : "."));
    }
  } else console.log("Not a git checkout: reinstalling the files as they are.");
  if (process.argv.includes("--no-install")) return 0;
  const r = spawnSync("/bin/bash", [join("scripts", "install.sh")], { cwd: repo, stdio: "inherit" });
  if (r.error) {
    console.error("Could not run the installer: " + r.error.message);
    return 1;
  }
  if (r.status === 0) console.log("Then: reload the Pre Motion plugin (UXP Developer Tools > Reload) and restart your MCP client.");
  return r.status ?? 1;
}

process.exit(main());
