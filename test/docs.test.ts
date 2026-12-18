// The docs can't drift: links and file mentions resolve, the README's tool table lists exactly the server's tools,
// and every PRE_MOTION_ setting the code reads is in the README's Configuration table.
import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import type { Bridge } from "../src/bridge.ts";
import { createServer } from "../src/server.ts";
import { toolsDoc } from "../scripts/tools-doc.ts";

const root = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const DOCS = ["README.md", "INSTALL.md", "CONTRIBUTING.md", "CHANGELOG.md", "CLAUDE.md", ...readdirSync(new URL("docs/", root)).map((f) => "docs/" + f)];

test("relative links and file mentions in the docs resolve", () => {
  const bad: string[] = [];
  for (const doc of DOCS) {
    const text = read(doc);
    const base = new URL(doc, root);
    for (const m of text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
      if (/^[a-z]+:/.test(m[1])) continue;
      if (!existsSync(new URL(m[1], base))) bad.push(`${doc}: link ${m[1]}`);
    }
    // `docs/x.md`, `scripts/x.ts`, `INSTALL.md` named in backticks
    for (const m of text.matchAll(/`((?:docs|scripts|src|test|plugin-src)\/[\w./-]+\.(?:md|ts|sh|json)|[A-Z]+\.md)`/g)) {
      if (!existsSync(new URL(m[1], root))) bad.push(`${doc}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("the README's tool table lists exactly the server's tools", () => {
  const stub: Bridge = { call: async () => ({}), warning: () => undefined, close: async () => {} };
  const { tools } = createServer(stub);
  const table = read("README.md").split("## Tools")[1].split("\n## ")[0];
  const listed = new Set<string>();
  for (const line of table.split("\n")) {
    const cell = line.split("|")[2] ?? "";
    for (const m of cell.matchAll(/`([a-z_]+)`/g)) listed.add(m[1]);
  }
  assert.deepEqual([...listed].sort(), [...tools].filter((t) => t !== "load_tools").sort());
});

test("every PRE_MOTION_ setting the code reads is documented", () => {
  const readme = read("README.md");
  const used = new Set<string>();
  for (const dir of ["src", "scripts"]) {
    for (const f of readdirSync(new URL(dir + "/", root), { recursive: true }) as string[]) {
      if (!f.endsWith(".ts")) continue;
      for (const m of read(`${dir}/${f}`).matchAll(/process\.env\.(PRE_MOTION_[A-Z_]+)/g)) used.add(m[1]);
    }
  }
  const missing = [...used].filter((v) => !readme.includes("`" + v + "`"));
  assert.deepEqual(missing, []);
});

test("docs/tools.md is the server's tools as registered (npm run docs writes it)", () => {
  assert.equal(readFileSync(new URL("../docs/tools.md", import.meta.url), "utf8"), toolsDoc(), "docs/tools.md is out of date: npm run docs");
});
