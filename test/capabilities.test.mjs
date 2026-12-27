import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CAPABILITY_IDS, DEFAULT_REGISTRY, validateRegistryGraph } from "../app/capabilities/registry.mjs";
import { PRESETS } from "../app/capabilities/presets.mjs";
import { createProfileStore } from "../app/capabilities/profiles.mjs";
import { createPackInstaller, encodePackBundle, verifyArchiveEntryPath, verifySha256 } from "../app/capabilities/installer.mjs";
import { createCapabilityManager } from "../app/capabilities/manager.mjs";

function makeInstalledRegistry(overrides = {}) {
  const clone = {};
  for (const [id, entry] of Object.entries(DEFAULT_REGISTRY)) {
    clone[id] = {
      ...entry,
      dependencies: [...entry.dependencies],
      permissions: [...entry.permissions],
      platforms: [...entry.platforms],
      ...(entry.anyOfDependencies ? { anyOfDependencies: entry.anyOfDependencies.map(g => [...g]) } : {}),
      ...(entry.operationRequirements ? { operationRequirements: structuredClone(entry.operationRequirements) } : {}),
      ...(id === "local-ai" || id === "meg-integration" ? { installStatus: "installed" } : {}),
      ...(overrides[id] || {}),
    };
  }
  return clone;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("registry contains all required capability ids and passes graph validation", () => {
  assert.deepEqual(CAPABILITY_IDS, [
    "artificial-life",
    "local-ai",
    "cloud-ai",
    "voice-input",
    "voice-output",
    "screen-vision",
    "env-awareness",
    "memory",
    "computer-control",
    "proactive",
    "background-goals",
    "wake-word",
    "meg-integration",
  ]);
  assert.equal(Object.isFrozen(CAPABILITY_IDS), true);
  assert.equal(Object.isFrozen(PRESETS), true);
  assert.deepEqual(PRESETS.classic, []);
  assert.deepEqual(PRESETS.living, ["artificial-life", "env-awareness"]);
  assert.deepEqual(PRESETS["voice-assistant"], ["artificial-life", "local-ai", "voice-input", "voice-output"]);
  assert.deepEqual(PRESETS["computer-agent"], ["local-ai", "screen-vision", "computer-control"]);
  assert.deepEqual(PRESETS.autonomous, ["artificial-life", "local-ai", "env-awareness", "memory", "proactive", "background-goals"]);
  assert.deepEqual(PRESETS.full, [...CAPABILITY_IDS]);
  assert.equal(PRESETS.custom, null);

  assert.equal(DEFAULT_REGISTRY["cloud-ai"].permissions.includes("cloud-processing"), true);
  assert.equal(DEFAULT_REGISTRY["screen-vision"].permissions.includes("screen-capture"), true);
  assert.equal(DEFAULT_REGISTRY["voice-input"].permissions.includes("microphone"), true);
  assert.equal(DEFAULT_REGISTRY["local-ai"].requiresPack, "local-model");
  assert.equal(DEFAULT_REGISTRY["local-ai"].installStatus, "not-installed");
  assert.equal(DEFAULT_REGISTRY["local-ai"].resourceClass, "heavy");
  assert.equal(DEFAULT_REGISTRY["voice-output"].installStatus, "builtin");
  assert.equal(DEFAULT_REGISTRY["meg-integration"].installStatus, "not-installed");
  assert.doesNotThrow(() => validateRegistryGraph(DEFAULT_REGISTRY));
});

test("validateRegistryGraph rejects circular and unknown dependencies", () => {
  const circular = {
    a: { id: "a", title: "A", dependencies: ["b"], platforms: ["win32"], permissions: [], resourceClass: "none", installStatus: "builtin" },
    b: { id: "b", title: "B", dependencies: ["a"], platforms: ["win32"], permissions: [], resourceClass: "none", installStatus: "builtin" },
  };
  assert.throws(() => validateRegistryGraph(circular), /circular/i);

  const anyOfCircular = {
    a: { id: "a", title: "A", dependencies: [], anyOfDependencies: [["b"]], platforms: ["win32"], permissions: [], resourceClass: "none", installStatus: "builtin" },
    b: { id: "b", title: "B", dependencies: ["a"], platforms: ["win32"], permissions: [], resourceClass: "none", installStatus: "builtin" },
  };
  assert.throws(() => validateRegistryGraph(anyOfCircular), /circular/i);

  const unknown = {
    a: { id: "a", title: "A", dependencies: ["missing-cap"], platforms: ["win32"], permissions: [], resourceClass: "none", installStatus: "builtin" },
  };
  assert.throws(() => validateRegistryGraph(unknown), /unknown/i);
});

test("classic default invokes zero factories and zero model loads", async () => {
  let factoryCalls = 0;
  let modelUnloads = 0;
  const manager = createCapabilityManager({
    onUnloadOwnedModel: async () => { modelUnloads += 1; },
  });
  const result = await manager.applyPreset("eve-1", "classic", {
    factories: {
      "local-ai": () => { factoryCalls += 1; return {}; },
      "artificial-life": () => { factoryCalls += 1; return {}; },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(factoryCalls, 0);
  assert.equal(modelUnloads, 0);
  assert.equal(manager.canWriteMemory("eve-1"), false);
  assert.equal(manager.canRunGoals("eve-1"), false);
});

test("operation-specific dependencies allow deterministic actions without LLM or vision", async () => {
  const manager = createCapabilityManager({ platform: "win32" });

  const controlRes = await manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => ({ stop() {} }),
  });
  assert.equal(controlRes.ok, true);

  assert.equal(manager.resolveOperation("eve-1", "computer-control", "open_app").ok, true);
  assert.equal(manager.resolveOperation("eve-1", "computer-control", "deterministic_command").ok, true);
  assert.equal(manager.resolveOperation("eve-1", "computer-control", "saved_routine").ok, true);

  const visual = manager.resolveOperation("eve-1", "computer-control", "visual_grounding");
  assert.equal(visual.ok, false);
  assert.deepEqual(visual.missingDependencies, ["screen-vision"]);
  assert.deepEqual(visual.missingPermissions, ["screen-capture"]);

  const visionRes = await manager.enable("eve-1", "screen-vision", {
    approvedPermissions: ["screen-capture"],
    factory: () => ({ stop() {} }),
  });
  assert.equal(visionRes.ok, true);
  assert.equal(manager.resolveOperation("eve-1", "computer-control", "visual_grounding").ok, true);

  const freeform = manager.resolveOperation("eve-1", "computer-control", "freeform_task");
  assert.equal(freeform.ok, false);
  assert.deepEqual(freeform.missingAnyOf, [["local-ai", "cloud-ai"]]);

  const goalsRes = await manager.enable("eve-1", "background-goals", {
    factory: () => ({ stop() {} }),
  });
  assert.equal(goalsRes.ok, true);
  assert.equal(manager.resolveOperation("eve-1", "background-goals", "timer").ok, true);
  assert.equal(manager.resolveOperation("eve-1", "background-goals", "reminder").ok, true);
  assert.equal(manager.resolveOperation("eve-1", "background-goals", "event_watch").ok, false);
  assert.deepEqual(manager.resolveOperation("eve-1", "background-goals", "autonomous_reasoning").missingAnyOf, [["local-ai", "cloud-ai"]]);
});

test("resolveEnable never auto-enables dependencies or auto-grants permissions", async () => {
  const manager = createCapabilityManager();
  const res = await manager.enable("eve-1", "wake-word", { factory: () => ({}) });
  assert.equal(res.ok, false);
  assert.deepEqual(res.missingDependencies, ["voice-input"]);
  assert.deepEqual(res.missingPermissions, ["microphone"]);
  assert.equal(manager.isEnabled("eve-1", "voice-input"), false);
  assert.equal(manager.isEnabled("eve-1", "wake-word"), false);
});

test("disabling env-awareness suspends reverse dependent proactive", async () => {
  const stopped = [];
  const manager = createCapabilityManager();
  await manager.enable("eve-1", "env-awareness", {
    factory: () => ({ stop: () => stopped.push("env-awareness") }),
  });
  const proactiveRes = await manager.enable("eve-1", "proactive", {
    factory: () => ({ stop: () => stopped.push("proactive") }),
  });
  assert.equal(proactiveRes.ok, true);
  assert.equal(manager.isEnabled("eve-1", "proactive"), true);

  await manager.disable("eve-1", "env-awareness");
  assert.equal(manager.getState("eve-1", "env-awareness").runtimeState, "disabled");
  assert.equal(manager.getState("eve-1", "proactive").runtimeState, "suspended");
  assert.deepEqual(stopped.includes("proactive"), true);
  assert.deepEqual(stopped.includes("env-awareness"), true);
});

test("rapid enable -> disable -> enable discards stale async factory and disposes leaked handle", async () => {
  const d1 = deferred();
  const events = [];
  const manager = createCapabilityManager();

  const p1 = manager.enable("eve-1", "env-awareness", {
    factory: async () => {
      events.push("f1-start");
      await d1.promise;
      events.push("f1-resolve");
      return { id: "stale", dispose: () => events.push("f1-disposed") };
    },
  });

  // Allow f1 to start executing before superseding it
  await Promise.resolve();
  await Promise.resolve();

  const p2 = manager.disable("eve-1", "env-awareness");
  const p3 = manager.enable("eve-1", "env-awareness", {
    factory: async () => {
      events.push("f2-start");
      return { id: "fresh", stop: () => events.push("f2-stopped") };
    },
  });

  d1.resolve();
  const [r1, , r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, false);
  assert.equal(r3.ok, true);
  assert.equal(events.includes("f1-disposed"), true);
  assert.equal(events.includes("f2-stopped"), false);
  assert.equal(manager.getState("eve-1", "env-awareness").runtimeState, "enabled");
});

test("applyPreset rolls back capabilities started before a factory failure", async () => {
  const stopped = [];
  const registry = makeInstalledRegistry();
  const manager = createCapabilityManager({ registry, platform: "win32" });

  const res = await manager.applyPreset("eve-1", "living", {
    factories: {
      "artificial-life": () => ({ stop: () => stopped.push("artificial-life") }),
      "env-awareness": () => { throw new Error("sensor boom"); },
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.failedCapability, "env-awareness");
  assert.match(String(res.error), /sensor boom/);
  assert.deepEqual(res.rolledBack, ["artificial-life"]);
  assert.equal(stopped.includes("artificial-life"), true);
  assert.equal(manager.isEnabled("eve-1", "artificial-life"), false);
  assert.equal(manager.isEnabled("eve-1", "env-awareness"), false);
});

test("per-instance isolation keeps eve-1, eve-2, wall-e, and shinchan independent", async () => {
  const manager = createCapabilityManager();
  await manager.enable("eve-1", "memory", { factory: () => ({ stop() {} }) });
  await manager.enable("wall-e", "background-goals", { factory: () => ({ stop() {} }) });

  assert.equal(manager.canWriteMemory("eve-1"), true);
  assert.equal(manager.canWriteMemory("eve-2"), false);
  assert.equal(manager.canWriteMemory("wall-e"), false);
  assert.equal(manager.canWriteMemory("shinchan"), false);

  assert.equal(manager.canRunGoals("wall-e"), true);
  assert.equal(manager.canRunGoals("eve-1"), false);
  await manager.suspend("wall-e", "background-goals");
  assert.equal(manager.canRunGoals("wall-e"), false);
});

test("shared owned model refcount unloads only at zero and never unloads external Ollama", async () => {
  const unloads = [];
  const registry = makeInstalledRegistry();
  const ownedManager = createCapabilityManager({
    registry,
    modelOwnership: () => "app-owned",
    onUnloadOwnedModel: async id => { unloads.push(id); },
  });

  await ownedManager.enable("eve-1", "local-ai", { factory: () => ({ stop() {} }) });
  await ownedManager.enable("eve-2", "local-ai", { factory: () => ({ stop() {} }) });
  await ownedManager.disable("eve-1", "local-ai");
  assert.deepEqual(unloads, []);
  await ownedManager.disable("eve-2", "local-ai");
  assert.deepEqual(unloads, ["local-ai"]);

  const externalUnloads = [];
  const externalManager = createCapabilityManager({
    registry,
    modelOwnership: () => "external",
    onUnloadOwnedModel: async id => { externalUnloads.push(id); },
  });
  await externalManager.enable("eve-1", "local-ai", { factory: () => ({ stop() {} }) });
  await externalManager.disable("eve-1", "local-ai");
  assert.deepEqual(externalUnloads, []);
});

test("permission revocation bumps version, stops dependents, and quarantines on unconfirmed control stop", async () => {
  const stopped = [];
  const manager = createCapabilityManager({
    platform: "win32",
    onRevokeControl: async () => ({ confirmedStopped: false }),
  });
  assert.equal(manager.getPermissionVersion("eve-1"), 1);

  await manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => ({ stop: () => stopped.push("computer-control") }),
  });
  assert.equal(manager.isEnabled("eve-1", "computer-control"), true);

  await manager.revokePermission("eve-1", "computer-control");
  assert.equal(manager.getPermissionVersion("eve-1"), 2);
  assert.equal(manager.isEnabled("eve-1", "computer-control"), false);
  assert.equal(stopped.includes("computer-control"), true);
  assert.equal(manager.isQuarantined("eve-1"), true);

  const blocked = await manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => ({ stop() {} }),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.quarantined, true);

  manager.clearQuarantine("eve-1");
  assert.equal(manager.isQuarantined("eve-1"), false);
  const allowed = await manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => ({ stop() {} }),
  });
  assert.equal(allowed.ok, true);
});

test("fault isolation sets failed capability to error without breaking siblings", async () => {
  const manager = createCapabilityManager();
  await manager.enable("eve-1", "env-awareness", { factory: () => ({ stop() {} }) });
  const bad = await manager.enable("eve-1", "memory", {
    factory: async () => { throw new Error("disk full"); },
  });
  assert.equal(bad.ok, false);
  assert.equal(manager.getState("eve-1", "memory").runtimeState, "error");
  assert.match(String(manager.getState("eve-1", "memory").lastError), /disk full/);
  assert.equal(manager.isEnabled("eve-1", "env-awareness"), true);
  assert.equal(manager.canWriteMemory("eve-1"), false);
});

test("unsupported platform check blocks darwin and linux on Windows-only capability", () => {
  const winOnlyRegistry = makeInstalledRegistry({
    "computer-control": {
      ...DEFAULT_REGISTRY["computer-control"],
      platforms: ["win32"],
    },
  });
  for (const platform of ["darwin", "linux"]) {
    const manager = createCapabilityManager({ registry: winOnlyRegistry, platform });
    const check = manager.resolveEnable("eve-1", "computer-control", ["computer-control"]);
    assert.equal(check.ok, false);
    assert.equal(check.unsupportedPlatform, true);
  }
  const winManager = createCapabilityManager({ registry: winOnlyRegistry, platform: "win32" });
  assert.equal(winManager.resolveEnable("eve-1", "computer-control", ["computer-control"]).ok, true);
});

test("pack installer enforces sha256, zip-slip defense, signature, version match, and recovers stale tmp dirs", async t => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), "dc-pack-"));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));

  assert.throws(() => verifyArchiveEntryPath("../escape.txt", baseDir));
  assert.throws(() => verifyArchiveEntryPath("sub/../../escape.txt", baseDir));
  assert.throws(() => verifyArchiveEntryPath("/etc/passwd", baseDir));
  assert.throws(() => verifyArchiveEntryPath("C:\\Windows\\System32\\x.dll", baseDir));
  assert.throws(() => verifyArchiveEntryPath("bad\0name.txt", baseDir));
  assert.throws(() => verifyArchiveEntryPath("manifest.json.", baseDir));
  assert.throws(() => verifyArchiveEntryPath("manifest.json ", baseDir));
  assert.throws(() => verifyArchiveEntryPath("file.txt:ads", baseDir));
  assert.throws(() => verifyArchiveEntryPath("CON.txt", baseDir));
  assert.doesNotThrow(() => verifyArchiveEntryPath("weights/model.bin", baseDir));

  const bundleBytes = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "weights/model.bin", data: Buffer.from("pack-binary-data") }],
  });
  const goodHash = createHash("sha256").update(bundleBytes).digest("hex");
  assert.equal(verifySha256(bundleBytes, goodHash), true);
  assert.equal(verifySha256(bundleBytes, "0".repeat(64)), false);

  const staleTmp = path.join(baseDir, ".tmp-local-model-123");
  mkdirSync(staleTmp, { recursive: true });
  writeFileSync(path.join(staleTmp, "partial"), "x");

  const installer = createPackInstaller({
    baseDir,
    verifySignature: ({ signature }) => signature === "valid-sig",
  });

  const recovered = installer.recoverIncompleteInstalls();
  assert.deepEqual(recovered, [".tmp-local-model-123"]);
  assert.equal(existsSync(staleTmp), false);

  // Bad hash rejected
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: "0".repeat(64),
    bytes: bundleBytes,
    signature: "valid-sig",
  }));

  // Caller-supplied entries MUST be rejected (cannot bypass verified archive bytes)
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: goodHash,
    bytes: bundleBytes,
    entries: [{ path: "weights/evil.bin", data: Buffer.from("spoofed") }],
    signature: "valid-sig",
  }), /derived from verified archive bytes/i);

  // Zip-slip inside verified bytes rejected
  const slipBytes = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "../escape.bin", data: Buffer.from("x") }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(slipBytes).digest("hex"),
    bytes: slipBytes,
    signature: "valid-sig",
  }));

  // Bad signature rejected
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: goodHash,
    bytes: bundleBytes,
    signature: "bad-sig",
  }));

  // Version mismatch inside verified bytes rejected
  const wrongVerBytes = encodePackBundle({
    id: "local-model",
    version: "2.0.0",
    files: [{ path: "weights/model.bin", data: Buffer.from("x") }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(wrongVerBytes).digest("hex"),
    bytes: wrongVerBytes,
    signature: "valid-sig",
  }));

  // Per-file sha256 tampering inside bundle rejected
  const tamperedFileBytes = Buffer.from(JSON.stringify({
    format: "dc-pack-v1",
    manifest: { id: "local-model", version: "1.0.0" },
    files: [{
      path: "weights/model.bin",
      dataBase64: Buffer.from("tampered").toString("base64"),
      sha256: createHash("sha256").update(Buffer.from("original")).digest("hex"),
    }],
  }));
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(tamperedFileBytes).digest("hex"),
    bytes: tamperedFileBytes,
    signature: "valid-sig",
  }), /sha-256/i);

  // TOCTOU caller buffer mutation during async verifySignature must NOT corrupt installed files
  const mutable = new Uint8Array(bundleBytes);
  const toctouInstaller = createPackInstaller({
    baseDir,
    verifySignature: async ({ bytes, signature }) => {
      // Mutate caller's original buffer after copy was hashed
      mutable.fill(0x41);
      return signature === "valid-sig" && !bytes.equals(mutable);
    },
  });
  const installed = await toctouInstaller.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: goodHash,
    bytes: mutable,
    signature: "valid-sig",
  });
  assert.equal(installed.ok, true);
  assert.equal(readFileSync(path.join(installed.path, "weights/model.bin"), "utf8"), "pack-binary-data");
});

test("profile store persists per-instance profiles atomically and migrates legacy configs to classic", t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-profiles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "profiles.json");

  // Missing file defaults cleanly
  const missingStore = createProfileStore(filePath);
  missingStore.load();
  assert.deepEqual(missingStore.getInstance("eve-1"), {
    preset: "classic",
    desiredCapabilities: [],
    approvedPermissions: [],
    overrides: {},
  });

  // Legacy JSON migrates cleanly
  writeFileSync(filePath, JSON.stringify({ companion: "eve", sound: true }), "utf8");
  const legacyStore = createProfileStore(filePath);
  legacyStore.load();
  assert.equal(legacyStore.getInstance("eve-1").preset, "classic");

  legacyStore.setInstance("eve-1", {
    preset: "living",
    desiredCapabilities: ["artificial-life", "env-awareness"],
    approvedPermissions: [],
  });
  legacyStore.setInstance("eve-2", {
    preset: "classic",
    desiredCapabilities: [],
  });
  legacyStore.save();

  const reloaded = createProfileStore(filePath);
  reloaded.load();
  assert.equal(reloaded.getInstance("eve-1").preset, "living");
  assert.deepEqual(reloaded.getInstance("eve-1").desiredCapabilities, ["artificial-life", "env-awareness"]);
  assert.equal(reloaded.getInstance("eve-2").preset, "classic");
  reloaded.deleteInstance("eve-1");
  reloaded.save();

  const afterDelete = createProfileStore(filePath);
  afterDelete.load();
  assert.equal(afterDelete.getInstance("eve-1").preset, "classic");
  assert.equal(afterDelete.getInstance("eve-2").preset, "classic");
});

// --- Regression tests for review findings (Issues 1-9) ---

test("external signal already aborted prevents factory call and resets state cleanly", async () => {
  let calls = 0;
  let unloads = 0;
  const registry = makeInstalledRegistry();
  const manager = createCapabilityManager({
    registry,
    onUnloadOwnedModel: async () => { unloads += 1; },
  });
  const ac = new AbortController();
  ac.abort();

  const res = await manager.enable("eve-1", "local-ai", {
    signal: ac.signal,
    factory: () => { calls += 1; return { stop() {} }; },
  });
  assert.equal(res.ok, false);
  assert.equal(res.aborted, true);
  assert.equal(calls, 0);
  assert.equal(unloads, 0);
  const state = manager.getState("eve-1", "local-ai");
  assert.equal(state.runtimeState, "disabled");
  assert.equal(state.desiredState, "disabled");
});

test("external signal aborting during factory disposes handle, resets state, and releases owned model hold", async () => {
  const gate = deferred();
  let disposed = false;
  let unloads = 0;
  const registry = makeInstalledRegistry();
  const manager = createCapabilityManager({
    registry,
    onUnloadOwnedModel: async () => { unloads += 1; },
  });
  const ac = new AbortController();

  const p = manager.enable("eve-1", "local-ai", {
    signal: ac.signal,
    factory: async () => {
      await gate.promise;
      return { dispose: () => { disposed = true; } };
    },
  });

  await Promise.resolve();
  await Promise.resolve();
  ac.abort();
  gate.resolve();

  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.aborted, true);
  assert.equal(disposed, true);
  assert.equal(unloads, 1);
  const state = manager.getState("eve-1", "local-ai");
  assert.equal(state.runtimeState, "disabled");
  assert.equal(state.desiredState, "disabled");
});

test("queued enable cannot bypass revokePermission and does not leak permissions on failure", async () => {
  const gate = deferred();
  let firstDisposed = false;
  let secondCalled = false;
  const manager = createCapabilityManager({
    platform: "win32",
    onRevokeControl: async () => ({ confirmedStopped: true }),
  });

  const p1 = manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: async () => {
      await gate.promise;
      return { dispose: () => { firstDisposed = true; } };
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  // Queue a second enable while first is awaiting factory
  const p2 = manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => {
      secondCalled = true;
      return { stop() {} };
    },
  });

  const revokePromise = manager.revokePermission("eve-1", "computer-control");
  gate.resolve();

  const [r1, r2] = await Promise.all([p1, p2, revokePromise]);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(secondCalled, false);
  assert.equal(manager.isEnabled("eve-1", "computer-control"), false);
  assert.equal(manager.getState("eve-1", "computer-control").desiredState, "disabled");
  assert.equal(firstDisposed, true);
});

test("suspend then disable unloads owned heavy model and concurrent disables unload exactly once", async () => {
  const unloads = [];
  const registry = makeInstalledRegistry();
  const manager = createCapabilityManager({
    registry,
    onUnloadOwnedModel: async id => { unloads.push(id); },
  });

  await manager.enable("eve-1", "local-ai", { factory: () => ({ stop() {} }) });
  await manager.suspend("eve-1", "local-ai");
  assert.deepEqual(unloads, []);
  await manager.disable("eve-1", "local-ai");
  assert.deepEqual(unloads, ["local-ai"]);

  // Concurrent disables from two instances unload exactly once
  unloads.length = 0;
  await manager.enable("eve-1", "local-ai", { factory: () => ({ stop() {} }) });
  await manager.enable("eve-2", "local-ai", { factory: () => ({ stop() {} }) });
  await Promise.all([
    manager.disable("eve-1", "local-ai"),
    manager.disable("eve-2", "local-ai"),
  ]);
  assert.deepEqual(unloads, ["local-ai"]);

  // Failed factory on last holder releases hold and unloads once
  unloads.length = 0;
  const bad = await manager.enable("eve-1", "local-ai", {
    factory: async () => { throw new Error("oom"); },
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(unloads, ["local-ai"]);
});

test("applyPreset preserves existing capabilities and permissions on validation or factory failure", async () => {
  const stopped = [];
  const registry = makeInstalledRegistry();
  const manager = createCapabilityManager({ registry, platform: "win32" });

  const initial = await manager.applyPreset("eve-1", "living", {
    factories: {
      "artificial-life": () => ({ stop: () => stopped.push("artificial-life") }),
      "env-awareness": () => ({ stop: () => stopped.push("env-awareness") }),
    },
  });
  assert.equal(initial.ok, true);

  // Factory failure in target preset must keep living capabilities enabled
  const failed = await manager.applyPreset("eve-1", "computer-agent", {
    approvedPermissions: ["computer-control", "screen-capture"],
    factories: {
      "local-ai": () => ({ stop: () => stopped.push("local-ai") }),
      "screen-vision": () => ({ stop: () => stopped.push("screen-vision") }),
      "computer-control": () => { throw new Error("control init fail"); },
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.failedCapability, "computer-control");
  assert.deepEqual(failed.rolledBack, ["screen-vision", "local-ai"]);
  assert.equal(manager.isEnabled("eve-1", "artificial-life"), true);
  assert.equal(manager.isEnabled("eve-1", "env-awareness"), true);
  assert.equal(manager.isEnabled("eve-1", "local-ai"), false);
  assert.equal(manager.isEnabled("eve-1", "screen-vision"), false);

  // Failed preset must not leak permissions into meta.approvedPermissions
  assert.deepEqual(
    manager.resolveEnable("eve-1", "screen-vision", []).missingPermissions,
    ["screen-capture"],
  );

  // Pre-validation failure (missing permission) must also preserve living capabilities
  const unpermitted = await manager.applyPreset("eve-1", "computer-agent", {
    approvedPermissions: [],
    factories: {},
  });
  assert.equal(unpermitted.ok, false);
  assert.equal(manager.isEnabled("eve-1", "artificial-life"), true);
  assert.equal(manager.isEnabled("eve-1", "env-awareness"), true);
});

test("suspend cancels a queued enable instead of short-circuiting", async () => {
  let called = false;
  const manager = createCapabilityManager();

  const pEnable = manager.enable("eve-1", "env-awareness", {
    factory: async () => {
      called = true;
      return { stop() {} };
    },
  });
  const pSuspend = manager.suspend("eve-1", "env-awareness");
  const [rEnable] = await Promise.all([pEnable, pSuspend]);
  assert.equal(rEnable.ok, false);
  assert.equal(called, false);
  assert.equal(manager.getState("eve-1", "env-awareness").runtimeState, "suspended");
  assert.equal(manager.getState("eve-1", "env-awareness").desiredState, "suspended");
});

test("suspend and disable cascade recursively through depth >= 2 reverse dependencies", async () => {
  const registry = {
    ...makeInstalledRegistry(),
    "deep-child": {
      id: "deep-child",
      title: "Deep Child",
      dependencies: ["proactive"],
      platforms: ["win32", "darwin", "linux"],
      permissions: [],
      resourceClass: "none",
      installStatus: "builtin",
    },
  };
  const manager = createCapabilityManager({ registry });
  assert.equal((await manager.enable("eve-1", "env-awareness", { factory: () => ({ stop() {} }) })).ok, true);
  assert.equal((await manager.enable("eve-1", "proactive", { factory: () => ({ stop() {} }) })).ok, true);
  assert.equal((await manager.enable("eve-1", "deep-child", { factory: () => ({ stop() {} }) })).ok, true);

  await manager.suspend("eve-1", "env-awareness");
  assert.equal(manager.getState("eve-1", "env-awareness").runtimeState, "suspended");
  assert.equal(manager.getState("eve-1", "proactive").runtimeState, "suspended");
  assert.equal(manager.getState("eve-1", "deep-child").runtimeState, "suspended");
});

test("onRevokeControl fails closed into quarantine on empty object or non-true confirmation", async () => {
  const manager = createCapabilityManager({
    platform: "win32",
    onRevokeControl: async () => ({}),
  });
  await manager.enable("eve-1", "computer-control", {
    approvedPermissions: ["computer-control"],
    factory: () => ({ stop() {} }),
  });
  await manager.revokePermission("eve-1", "computer-control");
  assert.equal(manager.isQuarantined("eve-1"), true);
});

test("pack installer fails closed without verifySignature, validates manifest id/case/type, and guards verifySha256", async t => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), "dc-pack-sec-"));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const payload = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "model.bin", data: Buffer.from("signed-pack") }],
  });
  const goodHash = createHash("sha256").update(payload).digest("hex");

  assert.equal(verifySha256(null, goodHash), false);
  assert.equal(verifySha256(undefined, goodHash), false);
  assert.equal(verifySha256(12345, goodHash), false);

  const defaultInstaller = createPackInstaller({ baseDir });
  await assert.rejects(() => defaultInstaller.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: goodHash,
    bytes: payload,
  }), /signature/i);

  const installer = createPackInstaller({
    baseDir,
    verifySignature: ({ signature }) => signature === "ok",
  });

  // Relative ./manifest.json with mismatched id
  const badIdBundle = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "./manifest.json", data: Buffer.from(JSON.stringify({ id: "wrong-id", version: "1.0.0" })) }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(badIdBundle).digest("hex"),
    bytes: badIdBundle,
    signature: "ok",
  }), /id/i);

  // Uppercase MANIFEST.JSON with mismatched version
  const badVerBundle = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "MANIFEST.JSON", data: Buffer.from(JSON.stringify({ id: "local-model", version: "9.9.9" })) }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(badVerBundle).digest("hex"),
    bytes: badVerBundle,
    signature: "ok",
  }), /version/i);

  // Non-object manifest JSON
  const nullManifestBundle = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "manifest.json", data: Buffer.from("null") }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(nullManifestBundle).digest("hex"),
    bytes: nullManifestBundle,
    signature: "ok",
  }), /object/i);

  const arrManifestBundle = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    files: [{ path: "manifest.json", data: Buffer.from("[]") }],
  });
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(arrManifestBundle).digest("hex"),
    bytes: arrManifestBundle,
    signature: "ok",
  }), /object/i);

  // Meta cannot override protected id/version; invalid base64 rejected strictly
  const metaOverrideBundle = encodePackBundle({
    id: "local-model",
    version: "1.0.0",
    meta: { id: "evil-id", version: "9.9.9", note: "ok" },
    files: [{ path: "a.bin", data: Buffer.from("x") }],
  });
  const parsedMeta = JSON.parse(metaOverrideBundle.toString("utf8"));
  assert.equal(parsedMeta.manifest.id, "local-model");
  assert.equal(parsedMeta.manifest.version, "1.0.0");
  assert.equal(parsedMeta.manifest.note, "ok");

  const badB64Bundle = Buffer.from(JSON.stringify({
    format: "dc-pack-v1",
    manifest: { id: "local-model", version: "1.0.0" },
    files: [{ path: "a.bin", dataBase64: "!!!not-base64!!!" }],
  }));
  await assert.rejects(() => installer.installPack({
    id: "local-model",
    version: "1.0.0",
    expectedSha256: createHash("sha256").update(badB64Bundle).digest("hex"),
    bytes: badB64Bundle,
    signature: "ok",
  }), /base64/i);
});
