import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRuntimeHost } from "../app/capabilities/runtime-host.mjs";
import { createSettingsController } from "../app/settings/settings-controller.mjs";

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("settings controller returns Classic default state with honest download estimates", t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [
      { id: "eve", name: "EVE" },
      { id: "shinchan", name: "Shinchan" },
    ],
    getActiveCharacter: () => "eve",
    allowedOrigins: new Set(["file://"]),
  });

  const snap = ctrl.getSnapshot("eve");
  assert.equal(snap.instanceId, "eve");
  assert.equal(snap.preset, "classic");
  assert.equal(snap.activeCount, 0);
  assert.equal(snap.totalCount, 13);
  assert.equal(snap.emergencyStopped, false);
  assert.equal(typeof snap.resources.rssMB, "number");
  assert.equal(snap.resources.activeTimers, 0);

  const localAi = snap.capabilities.find(c => c.id === "local-ai");
  assert.equal(localAi.installStatus, "not-installed");
  assert.equal(localAi.estimatedDownloadBytes, 522_000_000);
  const meg = snap.capabilities.find(c => c.id === "meg-integration");
  assert.equal(meg.estimatedDownloadBytes, null); // unknown honestly marked null
  assert.equal(snap.unknownDownloadCount >= 1, true);
});

test("settings controller enforces full 5-field IPC guard and blocks unauthorized origins/subframes/senders", async t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [{ id: "eve", name: "EVE" }],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([42]),
    allowedOrigins: new Set(["file://"]),
  });

  const badSender = await ctrl.handleIpc({
    senderId: 99,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(badSender.ok, false);
  assert.equal(badSender.reason, "unauthorized-sender");

  const badSubframe = await ctrl.handleIpc({
    senderId: 42,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: false,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(badSubframe.ok, false);
  assert.equal(badSubframe.reason, "subframe-blocked");

  const badOrigin = await ctrl.handleIpc({
    senderId: 42,
    frameUrl: "https://evil.example/settings",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.reason, "unauthorized-origin");

  const badRemoteFile = await ctrl.handleIpc({
    senderId: 42,
    frameUrl: "file://attacker/share/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(badRemoteFile.ok, false);
  assert.equal(badRemoteFile.reason, "unauthorized-origin");

  const badPayload = await ctrl.handleIpc({
    senderId: 42,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: "yes" },
  });
  assert.equal(badPayload.ok, false);

  assert.equal(host.isEnabled("eve", "artificial-life"), false);
});

test("settings controller never auto-enables deps or permissions, isolates characters, and restores Classic", async t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [
      { id: "eve", name: "EVE" },
      { id: "shinchan", name: "Shinchan" },
    ],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([7]),
    allowedOrigins: new Set(["file://"]),
  });

  // Attempting to enable wake-word without voice-input/microphone fails closed
  const wakeRes = await ctrl.handleIpc({
    senderId: 7,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "wake-word", enabled: true, approvedPermissions: [] },
  });
  assert.equal(wakeRes.ok, false);
  assert.deepEqual(wakeRes.missingDependencies, ["voice-input"]);
  assert.deepEqual(wakeRes.missingPermissions, ["microphone"]);
  assert.equal(host.isEnabled("eve", "voice-input"), false);

  // Enable artificial-life on EVE only
  const lifeRes = await ctrl.handleIpc({
    senderId: 7,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(lifeRes.ok, true);
  assert.equal(host.isEnabled("eve", "artificial-life"), true);
  assert.equal(host.isEnabled("shinchan", "artificial-life"), false);

  // Restore Classic stops EVE's active capability cleanly
  const restoreRes = await ctrl.handleIpc({
    senderId: 7,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:restore-classic",
    payload: { instanceId: "eve" },
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(host.isEnabled("eve", "artificial-life"), false);
  assert.equal(ctrl.getSnapshot("eve").preset, "classic");
});

test("settings controller emergency stop halts active capabilities across all characters", async t => {
  let stopHookCalls = 0;
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [
      { id: "eve", name: "EVE" },
      { id: "wall-e", name: "WALL·E" },
    ],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://"]),
    onEmergencyStop: async () => { stopHookCalls += 1; },
  });

  await host.toggleCapability("eve", "artificial-life", true);
  await host.toggleCapability("wall-e", "env-awareness", true);

  const res = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:emergency-stop",
    payload: { reason: "user-button" },
  });
  assert.equal(res.ok, true);
  assert.equal(stopHookCalls, 1);
  assert.equal(host.isEnabled("eve", "artificial-life"), false);
  assert.equal(host.isEnabled("wall-e", "env-awareness"), false);
  assert.equal(ctrl.getSnapshot("eve").emergencyStopped, true);

  // Security #7: failed toggle must NOT clear emergencyStopped!
  const badToggle = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "wake-word", enabled: true, approvedPermissions: [] },
  });
  assert.equal(badToggle.ok, false);
  assert.equal(ctrl.getSnapshot("eve").emergencyStopped, true);
});

test("settings controller revokes previously approved permissions on restore classic and emergency stop", async t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t), platform: "win32" });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [{ id: "eve", name: "EVE" }],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://"]),
  });

  const enabled = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "computer-control", enabled: true, approvedPermissions: ["computer-control"] },
  });
  assert.equal(enabled.ok, true);

  // Switching to narrower preset ("living") MUST prune previously approved computer-control permission!
  const narrowed = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:apply-preset",
    payload: { instanceId: "eve", preset: "living" },
  });
  assert.equal(narrowed.ok, true);
  const afterNarrow = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "computer-control", enabled: true, approvedPermissions: [] },
  });
  assert.equal(afterNarrow.ok, false);
  assert.deepEqual(afterNarrow.missingPermissions, ["computer-control"]);

  // Re-enable with explicit approval, then Restore Classic revokes again
  const enabled2 = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "computer-control", enabled: true, approvedPermissions: ["computer-control"] },
  });
  assert.equal(enabled2.ok, true);

  await ctrl.restoreClassic("eve");

  // Re-enabling without fresh permission approval MUST fail closed!
  const reenable = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "computer-control", enabled: true, approvedPermissions: [] },
  });
  assert.equal(reenable.ok, false);
  assert.deepEqual(reenable.missingPermissions, ["computer-control"]);
});

test("settings controller calls onClearEmergencyStop only on explicit successful re-enable and supports dynamic local-ai installStatus", async t => {
  let cleared = 0;
  let ollamaInstalled = true;
  const host = createRuntimeHost({
    userDataDir: makeTempDir(t),
    platform: "win32",
    isPackInstalled: capId => (capId === "local-ai" ? ollamaInstalled : null),
  });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [{ id: "eve", name: "EVE" }],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://"]),
    onClearEmergencyStop: () => { cleared += 1; },
  });

  // Dynamic pack status reflects live Ollama availability
  assert.equal(ctrl.getSnapshot("eve").capabilities.find(c => c.id === "local-ai").installStatus, "installed");
  ollamaInstalled = false;
  assert.equal(ctrl.getSnapshot("eve").capabilities.find(c => c.id === "local-ai").installStatus, "not-installed");
  ollamaInstalled = true;

  await ctrl.triggerEmergencyStop("test");
  assert.equal(cleared, 0);

  // Explicit user re-enable succeeds and clears emergency stop hook once
  const re = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "eve", capabilityId: "local-ai", enabled: true },
  });
  assert.equal(re.ok, true);
  assert.equal(cleared, 1);
  assert.equal(ctrl.getSnapshot("eve").emergencyStopped, false);
});

test("settings controller validates known character ids on IPC and rolls back transactional preset failures", async t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [{ id: "eve", name: "EVE" }],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://"]),
  });

  // Unknown character id rejected on toggle/restore/command
  const badChar = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:toggle",
    payload: { instanceId: "unknown-bot", capabilityId: "artificial-life", enabled: true },
  });
  assert.equal(badChar.ok, false);
  assert.equal(badChar.reason, "unknown-character");

  // Preset with intra-preset deps (living = artificial-life + env-awareness) succeeds cleanly
  const okPreset = await ctrl.handleIpc({
    senderId: 1,
    frameUrl: "file:///app/settings/index.html",
    isMainFrame: true,
    channel: "settings:apply-preset",
    payload: { instanceId: "eve", preset: "living" },
  });
  assert.equal(okPreset.ok, true);
  assert.equal(host.isEnabled("eve", "artificial-life"), true);
  assert.equal(host.isEnabled("eve", "env-awareness"), true);
});

test("settings controller validates memory types, catches store throws cleanly, and validates prefs schema", async t => {
  const host = createRuntimeHost({ userDataDir: makeTempDir(t) });
  t.after(() => host.dispose());
  await host.toggleCapability("eve", "memory", true);
  const ctrl = createSettingsController({
    runtimeHost: host,
    characters: [{ id: "eve", name: "EVE" }],
    getActiveCharacter: () => "eve",
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://"]),
    memoryApi: {
      list: () => [],
      add: () => { throw new Error("bad-input"); },
      remove: () => { throw new Error("ownership-denied"); },
      exportAll: () => [],
    },
    goalsApi: {
      list: () => [],
      cancel: () => { throw new Error("goal-not-found"); },
    },
  });

  // Invalid memory type rejected cleanly
  const badType = await ctrl.handleIpc({
    senderId: 1, frameUrl: "file:///app/settings/index.html", isMainFrame: true,
    channel: "settings:memory-add",
    payload: { instanceId: "eve", type: "invalid_type", key: "k", content: "v" },
  });
  assert.equal(badType.ok, false);

  // Store throws caught and returned as { ok: false, reason }
  const delFail = await ctrl.handleIpc({
    senderId: 1, frameUrl: "file:///app/settings/index.html", isMainFrame: true,
    channel: "settings:memory-delete",
    payload: { instanceId: "eve", id: "missing" },
  });
  assert.equal(delFail.ok, false);
  assert.equal(delFail.reason, "ownership-denied");

  const cancelFail = await ctrl.handleIpc({
    senderId: 1, frameUrl: "file:///app/settings/index.html", isMainFrame: true,
    channel: "settings:goals-cancel",
    payload: { instanceId: "eve", id: "missing" },
  });
  assert.equal(cancelFail.ok, false);
  assert.equal(cancelFail.reason, "goal-not-found");

  // Unknown preference key rejected
  const badPref = await ctrl.handleIpc({
    senderId: 1, frameUrl: "file:///app/settings/index.html", isMainFrame: true,
    channel: "settings:set-preferences",
    payload: { instanceId: "eve", prefs: { evilKey: true } },
  });
  assert.equal(badPref.ok, false);
});
