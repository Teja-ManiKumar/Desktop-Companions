import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRuntimeHost } from "../app/capabilities/runtime-host.mjs";

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "companions-runtime-host-"));
}

test("Classic default starts zero timers, zero optional capabilities, and zero callbacks", async () => {
  const dir = makeTempDir();
  try {
    const actions = [];
    const host = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      onClip: clip => actions.push(clip),
    });
    assert.equal(host.isEnabled("eve", "artificial-life"), false);
    assert.equal(host.isEnabled("eve", "local-ai"), false);
    assert.equal(host.isEnabled("eve", "computer-control"), false);
    assert.equal(host.activeTimerCount(), 0);
    assert.equal(actions.length, 0);
    await host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("enabling artificial-life runs life ticks, emits valid clips, and isolates other characters", async () => {
  const dir = makeTempDir();
  try {
    const clips = [];
    let now = 1_000_000;
    const host = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      clock: () => now,
      tickIntervalMs: 60_000, // manual ticks in test
      onClip: (id, clip) => clips.push({ id, clip }),
    });
    const res = await host.toggleCapability("eve", "artificial-life", true);
    assert.equal(res.ok, true);
    assert.equal(host.isEnabled("eve", "artificial-life"), true);
    assert.equal(host.isEnabled("shinchan", "artificial-life"), false);
    assert.equal(host.activeTimerCount(), 1);

    now += 500;
    const tickRes = host.stepLife("eve", { idleMs: 2_000, localHour: 14, userActive: false });
    assert.equal(tickRes.ok, true);
    assert.equal(typeof tickRes.clip, "string");
    assert.equal(typeof tickRes.behavior, "string");
    assert.equal(host.isEnabled("shinchan", "artificial-life"), false);

    // Switching active character to shinchan (Classic) stops eve's background timer cleanly
    host.setActiveCharacter("shinchan");
    assert.equal(host.activeTimerCount(), 0);
    assert.equal(host.isEnabled("eve", "artificial-life"), true);
    assert.equal(host.isEnabled("shinchan", "artificial-life"), false);

    // Disabling tears down cleanly and persists zero enabled capabilities
    const dis = await host.toggleCapability("eve", "artificial-life", false);
    assert.equal(dis.ok, true);
    assert.equal(host.isEnabled("eve", "artificial-life"), false);
    assert.equal(host.activeTimerCount(), 0);
    await host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("artificial-life drives persist across runtime-host restarts", async () => {
  const dir = makeTempDir();
  try {
    let now = 2_000_000;
    const host1 = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      clock: () => now,
      tickIntervalMs: 60_000,
    });
    await host1.toggleCapability("eve", "artificial-life", true);
    now += 1000;
    const first = host1.stepLife("eve", { idleMs: 600_000, localHour: 23, userActive: false });
    assert.equal(first.ok, true);
    const savedState = first.state;
    await host1.dispose();

    const host2 = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      clock: () => now + 5000,
      tickIntervalMs: 60_000,
    });
    assert.equal(host2.isEnabled("eve", "artificial-life"), false); // fresh runtime does NOT silently start until restored
    const restored = host2.getSavedLifeState("eve");
    assert.ok(restored);
    assert.equal(restored.state, savedState);
    await host2.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deterministic Tier 0 commands work without any LLM and respect computer-control permission", async () => {
  const dir = makeTempDir();
  try {
    const dispatched = [];
    const host = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      aliases: { notepad: "notepad.exe" },
      onAction: (id, cmd) => dispatched.push({ id, cmd }),
    });
    // Lifecycle & placement work with zero LLM
    const sleep = await host.runDeterministicCommand("eve", "go to sleep");
    assert.equal(sleep.ok, true);
    assert.equal(sleep.tier, 0);
    assert.equal(dispatched.at(-1).cmd.state, "sleeping");

    const follow = await host.runDeterministicCommand("eve", "follow me");
    assert.equal(follow.ok, true);
    assert.equal(dispatched.at(-1).cmd.placement, "follow");

    // open_app requires explicit computer-control enable + permission
    const deniedOpen = await host.runDeterministicCommand("eve", "open notepad");
    assert.equal(deniedOpen.ok, false);
    assert.equal(deniedOpen.reason, "capability-disabled");

    // Enable computer-control explicitly (no LLM needed for open_app!)
    const en = await host.toggleCapability("eve", "computer-control", true, {
      approvedPermissions: ["computer-control"],
    });
    assert.equal(en.ok, true);
    const allowedOpen = await host.runDeterministicCommand("eve", "open notepad");
    assert.equal(allowedOpen.ok, true);
    assert.equal(allowedOpen.action.type, "open_app");
    assert.equal(allowedOpen.action.target, "notepad.exe");

    // Freeform request falls through to Tier 2 (no LLM invoked!)
    const freeform = await host.runDeterministicCommand("eve", "explain quantum tunneling");
    assert.equal(freeform.ok, false);
    assert.equal(freeform.tier, 2);
    await host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildMenuItems reflects active character isolation without modifying Classic defaults", async () => {
  const dir = makeTempDir();
  try {
    const host = createRuntimeHost({ userDataDir: dir, platform: "win32", tickIntervalMs: 60_000 });
    await host.toggleCapability("eve", "artificial-life", true);
    const eveItems = host.describeCapabilities("eve");
    const shinchanItems = host.describeCapabilities("shinchan");
    assert.equal(eveItems.find(c => c.id === "artificial-life").enabled, true);
    assert.equal(shinchanItems.find(c => c.id === "artificial-life").enabled, false);
    assert.equal(eveItems.find(c => c.id === "local-ai").enabled, false);
    await host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("regression: resume after character switch resets lastTickAt, fullscreen key maps properly, and rejected onClip retries", async () => {
  const dir = makeTempDir();
  try {
    let now = 5_000_000;
    let allowClip = false;
    const seen = [];
    const host = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      clock: () => now,
      tickIntervalMs: 60_000,
      onClip: (_id, clip) => {
        if (!allowClip) return false;
        seen.push(clip);
        return true;
      },
    });
    await host.toggleCapability("eve", "artificial-life", true);
    // Suppressed clip must NOT lock lastClip
    const r1 = host.stepLife("eve", { idleMs: 0, localHour: 14, userActive: false, spatialContext: { fullScreen: true } });
    assert.equal(r1.ok, true);
    assert.equal(seen.length, 0);
    // Now allow clip: same clip should fire cleanly
    allowClip = true;
    host.stepLife("eve", { idleMs: 0, localHour: 14, userActive: false, spatialContext: { isFullscreen: true } });
    assert.equal(seen.length, 1);

    // Pause EVE for 1 hour by switching to shinchan, then resume
    host.setActiveCharacter("shinchan");
    now += 3_600_000;
    host.setActiveCharacter("eve");
    // No huge dtMs jump should push drives immediately into extreme sleep/rest
    const afterResume = host.stepLife("eve", { idleMs: 0, localHour: 14, userActive: true });
    assert.equal(afterResume.ok, true);
    assert.notEqual(afterResume.state, "sleeping");
    await host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("regression: runtime-host persists capability toggles and forwards onRevokeControl failure to quarantine", async () => {
  const dir = makeTempDir();
  try {
    let revokeCalls = 0;
    const host = createRuntimeHost({
      userDataDir: dir,
      platform: "win32",
      tickIntervalMs: 60_000,
      onRevokeControl: async () => {
        revokeCalls += 1;
        return { confirmedStopped: false };
      },
    });
    await host.toggleCapability("eve", "artificial-life", true);
    await host.toggleCapability("eve", "computer-control", true, { approvedPermissions: ["computer-control"] });
    const rev = await host.manager.revokePermission("eve", "computer-control");
    assert.equal(revokeCalls, 1);
    assert.equal(rev.quarantined, true);
    assert.equal(host.manager.isQuarantined("eve"), true);
    await host.dispose();

    // Verify desiredCapabilities persisted across restart without auto-starting
    const host2 = createRuntimeHost({ userDataDir: dir, platform: "win32", tickIntervalMs: 60_000 });
    assert.deepEqual(host2.getPersistedCapabilities("eve"), ["artificial-life"]);
    assert.equal(host2.isEnabled("eve", "artificial-life"), false);
    await host2.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
