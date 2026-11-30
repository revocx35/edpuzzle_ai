#!/usr/bin/env node
/*
 * Repo checks: JS syntax, manifest wiring, and a secret/path leak scan.
 * No dependencies; run with `npm run check`.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const problems = [];
const notes = [];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", ".git", "web-ext-artifacts"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// 1. syntax
const jsFiles = walk(path.join(root, "src")).filter((f) => f.endsWith(".js"));
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (err) {
    problems.push(`syntax: ${path.relative(root, file)} — ${String(err.stderr || err).split("\n")[0]}`);
  }
}

// 2. manifest wiring
const manifestPath = path.join(root, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const refs = new Set();
for (const value of Object.values(manifest.icons || {})) refs.add(value);
const action = manifest.action || {};
if (action.default_popup) refs.add(action.default_popup);
for (const value of Object.values(action.default_icon || {})) refs.add(value);
if (manifest.options_ui && manifest.options_ui.page) refs.add(manifest.options_ui.page);
if (manifest.background && manifest.background.scripts) manifest.background.scripts.forEach((s) => refs.add(s));
for (const cs of manifest.content_scripts || []) {
  (cs.js || []).forEach((s) => refs.add(s));
  (cs.css || []).forEach((s) => refs.add(s));
}
for (const ref of refs) {
  if (!fs.existsSync(path.join(root, ref))) problems.push(`manifest references missing file: ${ref}`);
}
const allowedScripts = new Set(jsFiles.map((f) => path.relative(root, f)));
for (const script of manifest.background.scripts || []) {
  if (!allowedScripts.has(script)) problems.push(`background script not found: ${script}`);
}

// 3. leak scan (src, manifest, docs; tests use fake keys)
const LEAKS = [
  [/sk-[A-Za-z0-9_-]{20,}/, "OpenAI-style key"],
  [/sk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic key"],
  [/AIza[0-9A-Za-z_-]{30,}/, "Google API key"],
  [/gh[pousr]_[A-Za-z0-9]{20,}/, "GitHub token"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/eyJhbGciOi[A-Za-z0-9_-]{20,}/, "JWT"],
  [/\/root\/\.(t3|cache|hermes)/, "absolute host path"],
  [new RegExp("/home/[a-z0-9_-]+/", "i"), "absolute home path"]
];
const scanFiles = [
  path.join(root, "manifest.json"),
  ...walk(path.join(root, "src")),
  ...["README.md", "ARCHITECTURE.md", "AGENTS.md"].map((f) => path.join(root, f))
].filter((f) => fs.existsSync(f) && !f.endsWith(".png"));

for (const file of scanFiles) {
  const text = fs.readFileSync(file, "utf8");
  for (const [re, label] of LEAKS) {
    if (re.test(text)) problems.push(`leak scan: ${label} in ${path.relative(root, file)}`);
  }
}

// 4. version consistency
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (pkg.version !== manifest.version) {
  problems.push(`version mismatch: package.json ${pkg.version} vs manifest.json ${manifest.version}`);
}

// 5. the never-submit guard and the auto-mode opt-in gate must stay testable
const domTest = fs.readFileSync(path.join(root, "test", "dom.test.mjs"), "utf8");
if (!/submitClicks/.test(domTest) || !/choiceClicks/.test(domTest)) {
  problems.push("test/dom.test.mjs lost the no-click assertions");
}
const autoTestPath = path.join(root, "test", "auto.test.mjs");
if (!fs.existsSync(autoTestPath)) {
  problems.push("test/auto.test.mjs is missing");
} else if (!/auto mode off leaves the page completely alone/.test(fs.readFileSync(autoTestPath, "utf8"))) {
  problems.push("test/auto.test.mjs lost the autoMode-off no-click test");
}
notes.push(`${jsFiles.length} JS files parsed`);
notes.push(`${refs.size} manifest references resolved`);
notes.push(`${scanFiles.length} files scanned for leaks`);

console.log(notes.join("\n"));
if (problems.length) {
  console.error("\nFAILED:");
  for (const p of problems) console.error(" - " + p);
  process.exit(1);
}
console.log("\nOK: syntax, manifest wiring, version, leak scan.");
