import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import downloads from "../app/downloads.json" with { type: "json" };

export function hasModel(id) {
  const rel = downloads.models[id].file;
  if (existsSync(new URL("../" + rel, import.meta.url))) return true;
  const externalRoot = process.env.COMPANIONS_MODELS_DIR;
  if (externalRoot) {
    const candidate = path.join(externalRoot, rel);
    if (existsSync(candidate)) return true;
    const byId = path.join(externalRoot, id, path.basename(rel));
    if (existsSync(byId)) return true;
  }
  return false;
}

export function withModels(...ids) {
  const missing = ids.filter(id => !hasModel(id));
  return missing.length
    ? (name, run) => test(name, { skip: "Optional assets. Run npm run model -- " + missing.join(" ") }, run)
    : test;
}
