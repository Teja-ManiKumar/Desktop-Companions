import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import downloads from "../app/downloads.json" with { type: "json" };

export function resolveModelPath(id) {
  const rel = downloads.models[id].file;
  const repoPath = new URL("../" + rel, import.meta.url);
  if (existsSync(repoPath)) return repoPath;
  const externalRoot = process.env.COMPANIONS_MODELS_DIR;
  if (externalRoot) {
    const candidate = path.join(externalRoot, rel);
    if (existsSync(candidate)) return candidate;
    const byId = path.join(externalRoot, id, path.basename(rel));
    if (existsSync(byId)) return byId;
    const byPreview = path.join(externalRoot, "previews", id, path.basename(rel));
    if (existsSync(byPreview)) return byPreview;
  }
  return null;
}

export function hasModel(id) {
  return resolveModelPath(id) !== null;
}

export function withModels(...ids) {
  const missing = ids.filter(id => !hasModel(id));
  return missing.length
    ? (name, run) => test(name, { skip: "Optional assets. Run npm run model -- " + missing.join(" ") }, run)
    : test;
}
