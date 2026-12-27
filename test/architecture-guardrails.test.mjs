import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function walk(dir, filter) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, filter));
    else if (filter(full)) out.push(full);
  }
  return out;
}

test("architecture boundary: goals-store never imports from app/memory/", () => {
  const src = readFileSync(path.join(root, "app/agent/goals-store.mjs"), "utf8");
  assert.doesNotMatch(src, /^\s*import\b.*memory\//m, "goals-store must stay decoupled from optional AI memory");
});

test("security boundary: control-service never passes fake originVerified:true or wrong elevated key to supervisor", () => {
  const src = readFileSync(path.join(root, "app/agent/control-service.mjs"), "utf8");
  assert.doesNotMatch(src, /originVerified\s*:\s*true/, "Never hardcode originVerified: true in control-service.mjs");
  assert.doesNotMatch(src, /\belevated\s*:\s*fg\.elevated\b/, "Use isElevated: fg.elevated to match classifyRisk()");
  assert.match(src, /\bisElevated\s*:\s*Boolean\(fg\.elevated\)|\bisElevated\s*:\s*fg\.elevated/, "control-service must pass isElevated");
});

test("security boundary: settings and library UI never use innerHTML, eval, or new Function", () => {
  const uiFiles = [
    ...walk(path.join(root, "app/settings"), f => f.endsWith(".js") || f.endsWith(".cjs")),
    ...walk(path.join(root, "app/library"), f => f.endsWith(".js") || f.endsWith(".cjs")),
  ];
  for (const file of uiFiles) {
    const src = readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    assert.doesNotMatch(src, /\binnerHTML\b|\bouterHTML\b|\beval\s*\(|\bnew\s+Function\b/, `Unsafe DOM/code sink in ${rel}`);
  }
});

test("security boundary: every HTML file under app/ defines a Content-Security-Policy with default-src", () => {
  const htmlFiles = walk(path.join(root, "app"), f => f.endsWith(".html"));
  assert.ok(htmlFiles.length >= 3);
  for (const file of htmlFiles) {
    const src = readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    assert.match(src, /http-equiv=["']Content-Security-Policy["']/i, `Missing CSP meta tag in ${rel}`);
    assert.match(src, /default-src\s+/i, `CSP missing default-src in ${rel}`);
  }
});

test("security boundary: overlay, settings, and library windows block both will-navigate and will-redirect", () => {
  for (const rel of ["app/companions.mjs", "app/settings/window.mjs", "app/library/window.mjs"]) {
    const src = readFileSync(path.join(root, rel), "utf8");
    assert.match(src, /["']will-navigate["']/, `${rel} must block will-navigate`);
    assert.match(src, /["']will-redirect["']/, `${rel} must block will-redirect`);
  }
});

test("security boundary: overlay CSP includes base-uri 'none' and form-action 'none'", () => {
  const html = readFileSync(path.join(root, "app/renderer/overlay.html"), "utf8");
  assert.match(html, /base-uri\s+'none'/i);
  assert.match(html, /form-action\s+'none'/i);
});

test("platform honesty boundary: Windows-only computer-control is restricted to win32 in registry", async () => {
  const { DEFAULT_REGISTRY } = await import("../app/capabilities/registry.mjs");
  assert.deepEqual(DEFAULT_REGISTRY["computer-control"].platforms, ["win32"]);
});

test("security boundary: untrusted notes escaping is case-insensitive and whitespace-tolerant", () => {
  const src = readFileSync(path.join(root, "app/agent/tiered-assistant.mjs"), "utf8");
  assert.doesNotMatch(src, /replaceAll\(\s*["']<\/UNTRUSTED_NOTES>["']/, "Use case-insensitive regex for </UNTRUSTED_NOTES> escaping");
});
