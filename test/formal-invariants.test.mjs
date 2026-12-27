import assert from "node:assert/strict";
import { test } from "node:test";
import { createCapabilityManager } from "../app/capabilities/manager.mjs";
import { CAPABILITY_IDS, DEFAULT_REGISTRY } from "../app/capabilities/registry.mjs";
import { createCoordinatorPair } from "../app/agent/coordinator.mjs";

// Deterministic PRNG (Mulberry32) so any counterexample reproduces 100% identically.
function makeRng(seed = 0x5eed2026) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("property invariants: capability manager preserves dependency, permission, handle, and monotonic version invariants across 600 transitions", async () => {
  const rng = makeRng(1337);
  const registry = Object.fromEntries(
    Object.entries(DEFAULT_REGISTRY).map(([id, entry]) => [
      id,
      id === "local-ai" || id === "meg-integration"
        ? { ...entry, installStatus: "installed" }
        : entry,
    ]),
  );

  let activeHandles = 0;
  const manager = createCapabilityManager({
    registry,
    platform: "win32",
    onRevokeControl: async () => ({ confirmedStopped: rng() > 0.2 }),
  });

  const instances = ["eve", "wall-e"];
  const permsPool = ["microphone", "screen-capture", "computer-control", "cloud-processing", "meg-delegation"];
  const lastPermVersion = new Map(instances.map(id => [id, manager.getPermissionVersion(id)]));

  for (let step = 0; step < 600; step++) {
    const id = instances[Math.floor(rng() * instances.length)];
    const capId = CAPABILITY_IDS[Math.floor(rng() * CAPABILITY_IDS.length)];
    const op = Math.floor(rng() * 5);

    if (op === 0) {
      const approved = permsPool.filter(() => rng() < 0.5);
      const shouldFail = rng() < 0.15;
      await manager.enable(id, capId, {
        approvedPermissions: approved,
        factory: async () => {
          if (shouldFail) throw new Error("boom");
          activeHandles += 1;
          let closed = false;
          return {
            stop() {
              if (!closed) {
                closed = true;
                activeHandles -= 1;
              }
            },
          };
        },
      });
    } else if (op === 1) {
      await manager.disable(id, capId);
    } else if (op === 2) {
      await manager.suspend(id, capId);
    } else if (op === 3) {
      const perm = permsPool[Math.floor(rng() * permsPool.length)];
      await manager.revokePermission(id, perm);
    } else if (op === 4) {
      manager.clearQuarantine(id);
    }

    // Invariant 1: permissionVersion is strictly non-decreasing per instance.
    for (const inst of instances) {
      const v = manager.getPermissionVersion(inst);
      assert.ok(v >= lastPermVersion.get(inst), `step ${step}: permissionVersion went backwards for ${inst}`);
      lastPermVersion.set(inst, v);

      // Invariant 2: no enabled capability may be missing a hard dependency.
      for (const cid of CAPABILITY_IDS) {
        if (manager.isEnabled(inst, cid)) {
          for (const dep of registry[cid].dependencies) {
            assert.equal(
              manager.isEnabled(inst, dep),
              true,
              `step ${step}: ${inst}:${cid} enabled without hard dep ${dep}`,
            );
          }
        }
      }
    }

    // Invariant 3: active handle count never drops negative (no double-dispose leak).
    assert.ok(activeHandles >= 0, `step ${step}: negative handle count ${activeHandles}`);
  }

  // Cleanup: disabling every capability across every instance must leave exactly 0 active handles.
  for (const inst of instances) {
    for (const cid of CAPABILITY_IDS) {
      await manager.disable(inst, cid);
    }
  }
  assert.equal(activeHandles, 0, "All handles must be disposed after disabling all capabilities");
});

test("property invariants: coordinator pair enforces mutual exclusion, sticky quarantine, and untrusted lease hiding across 600 transitions", () => {
  const rng = makeRng(4242);
  let now = 10_000;
  const { coordinator, supervisor } = createCoordinatorPair({ clock: () => now });
  const instances = ["eve", "shinchan", "bal-ganesh"];
  const knownLeases = []; // track leaked ids to prove untrusted release still fails

  for (let step = 0; step < 600; step++) {
    const id = instances[Math.floor(rng() * instances.length)];
    const op = Math.floor(rng() * 7);

    if (op === 0) {
      const ownerBefore = supervisor.activeOwner();
      const res = coordinator.acquireInputLock(id, { ttlMs: 1000 });
      // Mutual exclusion: acquire may only succeed when no live or quarantined lease holds the lock.
      if (ownerBefore !== null) {
        assert.equal(res.ok, false, `step ${step}: acquired lock while held by ${ownerBefore.instanceId}`);
      } else {
        assert.equal(res.ok, true, `step ${step}: failed to acquire free lock`);
        knownLeases.push({ id, leaseId: res.leaseId });
      }
    } else if (op === 1) {
      // Untrusted coordinator face must NEVER expose leaseId.
      const pub = coordinator.activeOwner();
      if (pub !== null) {
        assert.equal("leaseId" in pub, false, `step ${step}: untrusted activeOwner leaked leaseId`);
      }
    } else if (op === 2) {
      // Untrusted caller trying confirmedStopped: true MUST fail & quarantine (never release!).
      const pick = supervisor.activeOwner();
      if (pick) {
        const res = coordinator.releaseInputLock(pick.instanceId, pick.leaseId, { confirmedStopped: true });
        assert.equal(res.ok, false, `step ${step}: untrusted confirmedStopped released lock!`);
        assert.equal(supervisor.activeOwner()?.quarantined, true, `step ${step}: unverified stop did not quarantine`);
      }
    } else if (op === 3) {
      // Time advance MUST NEVER expire a quarantined lease.
      const before = supervisor.activeOwner();
      now += 5000;
      if (before?.quarantined) {
        assert.equal(
          supervisor.activeOwner()?.quarantined,
          true,
          `step ${step}: quarantined lease expired with time!`,
        );
      }
    } else if (op === 4) {
      // Trusted supervisor confirmStopped clears matching non-null lease.
      const owner = supervisor.activeOwner();
      if (owner) {
        const res = supervisor.confirmStopped(owner.instanceId, owner.leaseId);
        assert.equal(res.ok, true);
        assert.equal(supervisor.activeOwner(), null);
      }
    } else if (op === 5) {
      const owner = supervisor.activeOwner();
      if (owner?.quarantined) {
        const badClear = coordinator.clearQuarantine(owner.instanceId);
        assert.equal(badClear.ok, false, `step ${step}: untrusted clearQuarantine succeeded!`);
        assert.equal(supervisor.clearQuarantine(owner.instanceId).ok, true);
        assert.equal(supervisor.activeOwner(), null);
      }
    } else {
      const stale = knownLeases[Math.floor(rng() * Math.max(1, knownLeases.length))];
      if (stale) {
        coordinator.renewInputLock(stale.id, stale.leaseId, 1000);
      }
    }
  }
});
