import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { routeIntent } from "../app/agent/router.mjs";
import { createVerifier } from "../app/agent/verifier.mjs";
import { createScheduler } from "../app/agent/scheduler.mjs";
import { createCoordinator, createCoordinatorPair } from "../app/agent/coordinator.mjs";
import { createResourceGuard } from "../app/agent/resources.mjs";

describe("routeIntent (Tier 0 router)", () => {
  it("routes stop, cancel, and halt to done with kind=stop", () => {
    for (const phrase of ["stop", "  STOP ", "Cancel", "halt!"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.equal(res.action.type, "done");
      assert.equal(res.action.summary, "Stopped by user.");
      assert.equal(res.action.kind, "stop");
      assert.ok(typeof res.matched === "string" && res.matched.length > 0);
    }
  });

  it("routes lifecycle commands (sleep / wake)", () => {
    for (const phrase of ["sleep", "go to sleep", "Go To Sleep"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "lifecycle", state: "sleeping" });
    }
    for (const phrase of ["wake", "wake up", "  Wake Up  "]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "lifecycle", state: "waking" });
    }
  });

  it("routes placement commands (follow / guard / patrol)", () => {
    for (const phrase of ["follow", "follow me"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "placement", placement: "follow" });
    }
    for (const phrase of ["guard", "patrol"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "placement", placement: "guard" });
    }
  });

  it("resolves known app aliases case-insensitively and rejects unknown aliases to tier 2", () => {
    const aliases = { Notepad: "C:\\Windows\\notepad.exe", code: "code.exe" };
    const known = routeIntent("  Open notepad  ", aliases);
    assert.equal(known.tier, 0);
    assert.deepEqual(known.action, { type: "open_app", target: "C:\\Windows\\notepad.exe" });

    const unknown = routeIntent("open totally-unknown-bin", aliases);
    assert.equal(unknown.tier, 2);
    assert.equal(unknown.reason, "unknown-app-alias");

    // Prototype keys must never resolve as app aliases.
    const proto = routeIntent("open constructor", aliases);
    assert.equal(proto.tier, 2);
    assert.equal(proto.reason, "unknown-app-alias");
  });

  it("routes system queries (battery / ram / time)", () => {
    for (const phrase of ["battery", "battery status"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "system_query", metric: "battery" });
    }
    for (const phrase of ["ram", "memory usage"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "system_query", metric: "ram" });
    }
    for (const phrase of ["time", "what time is it", "What time is it?"]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 0);
      assert.deepEqual(res.action, { kind: "system_query", metric: "time" });
    }
  });

  it("falls back to tier 2 for freeform reasoning prompts and empty input", () => {
    for (const phrase of ["organize my downloads folder", "help me reply to Alice", "", "   "]) {
      const res = routeIntent(phrase);
      assert.equal(res.tier, 2);
      assert.equal(res.reason, "needs-reasoning");
    }
  });
});

describe("createVerifier (semantic verifier)", () => {
  it("rejects stale frames and missing observations, accepts fresh frames", () => {
    const verifier = createVerifier();
    verifier.recordAck("click:10,20", 1000);

    assert.deepEqual(verifier.verifyFreshFrame(999, "hash-a"), {
      ok: false,
      reason: "stale-frame",
    });
    assert.deepEqual(verifier.verifyFreshFrame(1000, "hash-a"), {
      ok: false,
      reason: "stale-frame",
    });
    assert.deepEqual(verifier.verifyFreshFrame(NaN, "hash-b"), {
      ok: false,
      reason: "missing-observation",
    });
    assert.deepEqual(verifier.verifyFreshFrame(1001, ""), {
      ok: false,
      reason: "missing-observation",
    });
    assert.deepEqual(verifier.verifyFreshFrame(1001, "   "), {
      ok: false,
      reason: "missing-observation",
    });
    assert.deepEqual(verifier.verifyFreshFrame(1001, "hash-b"), { ok: true });
  });

  it("fails closed when expected postcondition is missing or empty", () => {
    const verifier = createVerifier();
    for (const expected of [undefined, null, {}, { frameHashChanged: true }]) {
      const res = verifier.verifyPostcondition({
        expected,
        actualUia: [{ name: "Save", controlType: "Button" }],
        actualWindow: { title: "Editor", processName: "code.exe" },
      });
      assert.equal(res.ok, false);
      assert.ok(res.reasons.includes("no-semantic-postcondition"));
    }
  });

  it("does not treat changed frame hash alone as success; validates window and UIA semantics", () => {
    const verifier = createVerifier();
    // Even if caller observed a new frame hash, mismatched semantic expectation must fail.
    const fresh = verifier.verifyFreshFrame(2000, "brand-new-hash");
    assert.equal(fresh.ok, true);

    const failTitle = verifier.verifyPostcondition({
      expected: { windowTitleIncludes: "Settings" },
      actualWindow: { title: "Notepad", processName: "notepad.exe" },
      actualUia: [],
    });
    assert.equal(failTitle.ok, false);
    assert.ok(failTitle.reasons.length > 0);

    const failProcess = verifier.verifyPostcondition({
      expected: { processName: "chrome.exe" },
      actualWindow: { title: "Settings", processName: "msedge.exe" },
      actualUia: [],
    });
    assert.equal(failProcess.ok, false);
    assert.ok(failProcess.reasons.length > 0);

    const pass = verifier.verifyPostcondition({
      expected: {
        windowTitleIncludes: "editor",
        processName: "CODE.EXE",
        uiaPresentName: { name: "save", controlType: "button" },
        uiaAbsentName: "Error Dialog",
        uiaValueEquals: { name: "Filename", value: "notes.md" },
      },
      actualWindow: { title: "notes.md - Editor", processName: "code.exe" },
      actualUia: [
        { name: "Save", controlType: "Button", value: "" },
        { name: "Filename", controlType: "Edit", value: "notes.md" },
      ],
    });
    assert.deepEqual(pass, { ok: true, reasons: [] });

    const failAbsent = verifier.verifyPostcondition({
      expected: { uiaAbsentName: "error dialog" },
      actualUia: [{ name: "Error Dialog", controlType: "Window" }],
      actualWindow: { title: "Editor", processName: "code.exe" },
    });
    assert.equal(failAbsent.ok, false);

    const failValue = verifier.verifyPostcondition({
      expected: { uiaValueEquals: { name: "Filename", value: "other.md" } },
      actualUia: [{ name: "Filename", controlType: "Edit", value: "notes.md" }],
      actualWindow: { title: "Editor", processName: "code.exe" },
    });
    assert.equal(failValue.ok, false);

    const failAbsentMissingTree = verifier.verifyPostcondition({
      expected: { uiaAbsentName: "Error Dialog" },
      actualUia: null,
      actualWindow: { title: "Editor", processName: "code.exe" },
    });
    assert.equal(failAbsentMissingTree.ok, false);
  });

  it("detects stall at maxConsecutiveNoChange and resets on change", () => {
    const verifier = createVerifier({ maxConsecutiveNoChange: 3 });

    assert.deepEqual(verifier.detectStall("click:1,2", "h1"), { stalled: false, count: 1 });
    assert.deepEqual(verifier.detectStall("click:1,2", "h1"), { stalled: false, count: 2 });
    assert.deepEqual(verifier.detectStall("click:1,2", "h1"), { stalled: true, count: 3 });

    // Frame change resets counter
    assert.deepEqual(verifier.detectStall("click:1,2", "h2"), { stalled: false, count: 1 });
    // Action change resets counter
    assert.deepEqual(verifier.detectStall("type:hi", "h2"), { stalled: false, count: 1 });
  });
});

describe("createScheduler (budgeted perception-action scheduler)", () => {
  it("validates budget on construction", () => {
    assert.throws(
      () =>
        createScheduler({
          budget: { maxActions: 0, maxWallMs: 5000, maxConsecutiveNoChange: 3 },
        }),
      /Invalid budget/,
    );
  });

  it("stops when action budget is exceeded and invokes checkpoint", async () => {
    let now = 0;
    const checkpoints = [];
    const scheduler = createScheduler({
      budget: { maxActions: 2, maxWallMs: 10_000, maxConsecutiveNoChange: 3 },
      clock: () => now,
    });

    const stages = [];
    const result = await scheduler.runCycle({
      perceive: async ({ step }) => {
        stages.push(`perceive:${step}`);
        now += 10;
        return { frame: step };
      },
      reason: async ({ step }) => {
        stages.push(`reason:${step}`);
        return { action: { type: "click", x: 1, y: 2 } };
      },
      execute: async ({ step }) => {
        stages.push(`execute:${step}`);
        return { ackTs: now };
      },
      verify: async ({ step }) => {
        stages.push(`verify:${step}`);
        return { ok: true };
      },
      onCheckpoint: async (cp) => {
        checkpoints.push(cp);
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.stopReason, "action-budget-exceeded");
    assert.deepEqual(stages, [
      "perceive:0",
      "reason:0",
      "execute:0",
      "verify:0",
      "perceive:1",
      "reason:1",
      "execute:1",
      "verify:1",
    ]);
    assert.equal(checkpoints.length, 2);
    assert.equal(checkpoints[1].actionsExecuted, 2);
    assert.equal(checkpoints[1].step, 2);
    assert.equal(checkpoints[1].elapsedMs, 20);
  });

  it("stops when wall-clock budget is exceeded and invokes checkpoint", async () => {
    let now = 100;
    const checkpoints = [];
    const scheduler = createScheduler({
      budget: { maxActions: 10, maxWallMs: 50, maxConsecutiveNoChange: 3 },
      clock: () => now,
    });

    let executed = 0;
    const result = await scheduler.runCycle({
      perceive: async () => {
        now += 60;
        return { frame: 0 };
      },
      reason: async () => ({ action: { type: "click", x: 1, y: 2 } }),
      execute: async () => {
        executed += 1;
        return { ok: true };
      },
      verify: async () => ({ ok: true }),
      onCheckpoint: async (cp) => checkpoints.push(cp),
    });

    assert.equal(result.ok, false);
    assert.equal(result.stopReason, "time-budget-exceeded");
    assert.equal(executed, 0);
    assert.equal(checkpoints.length, 1);
    assert.equal(checkpoints[0].actionsExecuted, 0);
    assert.equal(checkpoints[0].elapsedMs, 60);
  });

  it("aborts cleanly between stages and invokes checkpoint", async () => {
    const controller = new AbortController();
    const checkpoints = [];
    const scheduler = createScheduler({
      budget: { maxActions: 5, maxWallMs: 10_000, maxConsecutiveNoChange: 3 },
      clock: () => 0,
    });

    let executeCalled = false;
    const result = await scheduler.runCycle({
      signal: controller.signal,
      perceive: async () => ({ frame: 1 }),
      reason: async () => {
        controller.abort();
        return { action: { type: "click", x: 5, y: 5 } };
      },
      execute: async () => {
        executeCalled = true;
        return {};
      },
      verify: async () => ({ ok: true }),
      onCheckpoint: async (cp) => checkpoints.push(cp),
    });

    assert.equal(result.ok, false);
    assert.equal(result.stopReason, "cancelled");
    assert.equal(executeCalled, false);
    assert.equal(checkpoints.length, 1);
    assert.equal(checkpoints[0].step, 0);
  });
});

describe("createCoordinator (input lease + shared brain queue)", () => {
  it("grants exclusive lease, denies 2nd companion, rejects wrong leaseId, and requires trusted supervisor to confirm stop", () => {
    let now = 1000;
    const { coordinator: coord, supervisor } = createCoordinatorPair({ clock: () => now });

    const first = coord.acquireInputLock("fox", { ttlMs: 5000 });
    assert.equal(first.ok, true);
    assert.equal(first.expiresAt, 6000);
    assert.ok(first.leaseId);
    // Security #6: coordinator.activeOwner() must NOT leak leaseId to untrusted companions!
    assert.equal(coord.activeOwner().leaseId, undefined);
    assert.equal(supervisor.activeOwner().leaseId, first.leaseId);

    const second = coord.acquireInputLock("cat", { ttlMs: 5000 });
    assert.equal(second.ok, false);
    assert.equal(second.owner, "fox");
    assert.equal(second.reason, "lease-held");

    assert.deepEqual(coord.renewInputLock("fox", "wrong-id", 5000), { ok: false });
    assert.equal(coord.renewInputLock("fox", first.leaseId, 8000).ok, true);
    assert.equal(coord.activeOwner().expiresAt, 9000);

    assert.equal(coord.releaseInputLock("fox", "wrong-id").ok, false);
    assert.equal(coord.activeOwner().instanceId, "fox");

    // Untrusted owning instance claiming confirmedStopped: true MUST NOT release the lease!
    const selfRelease = coord.releaseInputLock("fox", first.leaseId, { confirmedStopped: true });
    assert.equal(selfRelease.ok, false);
    assert.equal(selfRelease.quarantined, true);
    assert.equal(selfRelease.reason, "untrusted-stop-confirmation");
    assert.equal(coord.activeOwner().instanceId, "fox");

    // Trusted supervisor confirms execution has stopped -> clears quarantine and releases.
    assert.equal(supervisor.clearQuarantine("fox").ok, true);
    assert.equal(coord.activeOwner(), null);

    // After release, cat can acquire; trusted supervisor.confirmStopped releases cleanly.
    const catLease = coord.acquireInputLock("cat", { ttlMs: 5000 });
    assert.equal(catLease.ok, true);
    assert.equal(supervisor.confirmStopped("cat", "wrong-id").ok, false);
    assert.equal(supervisor.confirmStopped("cat", catLease.leaseId).ok, true);
    assert.equal(coord.activeOwner(), null);
  });

  it("quarantines lease when !confirmedStopped or untrusted caller and blocks expiry/handover until trusted supervisor clears", () => {
    let now = 1000;
    const { coordinator: coord, supervisor } = createCoordinatorPair({ clock: () => now });

    const lease = coord.acquireInputLock("fox", { ttlMs: 1000 });
    assert.equal(lease.ok, true);

    const releaseRes = coord.releaseInputLock("fox", lease.leaseId, { confirmedStopped: false });
    assert.equal(releaseRes.ok, false);
    assert.equal(releaseRes.quarantined, true);

    // Advance far past TTL — quarantined lease must NOT auto-clear!
    now = 999_999;
    assert.equal(coord.activeOwner().instanceId, "fox");

    const blocked = coord.acquireInputLock("cat");
    assert.equal(blocked.ok, false);
    assert.equal(blocked.owner, "fox");
    assert.equal(blocked.reason, "lease-held");
    assert.equal(blocked.quarantined, true);

    // Neither wrong instance NOR owning instance can clear quarantine via coordinator!
    assert.equal(coord.clearQuarantine("cat").ok, false);
    assert.equal(coord.clearQuarantine("fox").ok, false);
    assert.equal(coord.clearQuarantine("fox").reason, "untrusted-supervisor");
    assert.equal(coord.acquireInputLock("cat").ok, false);

    // Wrong instance fails even via supervisor; owning instance succeeds via trusted supervisor.
    assert.equal(supervisor.clearQuarantine("cat").ok, false);
    assert.equal(supervisor.clearQuarantine("fox").ok, true);
    assert.equal(coord.activeOwner(), null);
    assert.equal(coord.acquireInputLock("cat").ok, true);
  });

  it("createCoordinator() without a supervisorToken fails closed on self-confirmed release and clearQuarantine", () => {
    const coord = createCoordinator();
    const lease = coord.acquireInputLock("fox", { ttlMs: 1000 });
    assert.equal(lease.ok, true);
    const res = coord.releaseInputLock("fox", lease.leaseId, { confirmedStopped: true });
    assert.equal(res.ok, false);
    assert.equal(res.quarantined, true);
    assert.equal(coord.clearQuarantine("fox").ok, false);
    assert.equal(coord.activeOwner().instanceId, "fox");
  });

  it("auto-clears expired non-quarantined lease", () => {
    let now = 0;
    const coord = createCoordinator({ clock: () => now });
    const lease = coord.acquireInputLock("fox", { ttlMs: 1000 });
    assert.equal(lease.ok, true);

    now = 1000;
    assert.equal(coord.activeOwner(), null);
    assert.equal(coord.acquireInputLock("cat").ok, true);
  });

  it("serializes runSharedBrain calls with max concurrency 1 and recovers after errors", async () => {
    const coord = createCoordinator();
    let active = 0;
    let maxActive = 0;
    const order = [];

    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const p1 = coord.runSharedBrain("fox", async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("p1:start");
      await delay(20);
      order.push("p1:end");
      active -= 1;
      return "ok1";
    });

    const p2 = coord.runSharedBrain("cat", async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("p2:boom");
      await delay(10);
      active -= 1;
      throw new Error("brain-error");
    });

    const p3 = coord.runSharedBrain("dog", async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("p3:start");
      await delay(10);
      order.push("p3:end");
      active -= 1;
      return "ok3";
    });

    const r1 = await p1;
    await assert.rejects(() => p2, /brain-error/);
    const r3 = await p3;

    assert.equal(r1, "ok1");
    assert.equal(r3, "ok3");
    assert.equal(maxActive, 1);
    assert.deepEqual(order, ["p1:start", "p1:end", "p2:boom", "p3:start", "p3:end"]);
  });
});

describe("createResourceGuard (hysteresis)", () => {
  it("applies RAM hysteresis (82% suspends, 76% stays suspended, 71% resumes)", () => {
    const guard = createResourceGuard();

    const s1 = guard.evaluate({ ramUsedPct: 82, cpuPct: 20, batteryPct: 80, onBattery: false });
    assert.equal(s1.suspendCognitive, true);
    assert.equal(s1.throttle, true);
    assert.equal(s1.changed, true);
    assert.ok(s1.reasons.includes("ram-pressure"));

    const s2 = guard.evaluate({ ramUsedPct: 76, cpuPct: 20, batteryPct: 80, onBattery: false });
    assert.equal(s2.suspendCognitive, true);
    assert.equal(s2.throttle, true);
    assert.equal(s2.changed, false);

    const s3 = guard.evaluate({ ramUsedPct: 71, cpuPct: 20, batteryPct: 80, onBattery: false });
    assert.equal(s3.suspendCognitive, false);
    assert.equal(s3.throttle, false);
    assert.equal(s3.changed, true);
    assert.deepEqual(s3.reasons, []);
  });

  it("applies battery hysteresis (19% suspends, 22% stays suspended, plugged in resumes)", () => {
    const guard = createResourceGuard();

    const s1 = guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 19, onBattery: true });
    assert.equal(s1.suspendCognitive, true);
    assert.equal(s1.throttle, true);
    assert.equal(s1.changed, true);
    assert.ok(s1.reasons.includes("low-battery"));

    const s2 = guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 22, onBattery: true });
    assert.equal(s2.suspendCognitive, true);
    assert.equal(s2.changed, false);

    const s3 = guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 22, onBattery: false });
    assert.equal(s3.suspendCognitive, false);
    assert.equal(s3.throttle, false);
    assert.equal(s3.changed, true);

    // Also resumes on battery once >= 25%
    guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 20, onBattery: true });
    const s4 = guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 25, onBattery: true });
    assert.equal(s4.suspendCognitive, false);

    // Unknown onBattery (undefined) keeps prior battery-suspension state instead of clearing!
    guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 15, onBattery: true });
    const sUnknown = guard.evaluate({ ramUsedPct: 40, cpuPct: 10, batteryPct: 15, onBattery: undefined });
    assert.equal(sUnknown.suspendCognitive, true);
  });

  it("throttles on high CPU without suspending cognitive model", () => {
    const guard = createResourceGuard();
    const res = guard.evaluate({ ramUsedPct: 50, cpuPct: 95, batteryPct: 100, onBattery: false });
    assert.equal(res.throttle, true);
    assert.equal(res.suspendCognitive, false);
    assert.ok(res.reasons.includes("high-cpu"));
  });

  it("rejects invalid hysteresis thresholds", () => {
    assert.throws(() => createResourceGuard({ suspendRamPct: 72, resumeRamPct: 72 }), RangeError);
    assert.throws(() => createResourceGuard({ suspendRamPct: 70, resumeRamPct: 75 }), RangeError);
    assert.throws(() => createResourceGuard({ lowBatteryPct: 25, resumeBatteryPct: 25 }), RangeError);
    assert.throws(() => createResourceGuard({ lowBatteryPct: 30, resumeBatteryPct: 20 }), RangeError);
  });
});
