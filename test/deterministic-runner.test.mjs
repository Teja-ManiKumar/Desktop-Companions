import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createGoalStore } from "../app/agent/goals-store.mjs";
import { createDeterministicRunner } from "../app/agent/deterministic-runner.mjs";

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-tier0-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("deterministic runner handles timers and reminders in standalone goals-store without LLM or memory", async t => {
  let now = 1_000_000;
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-tier0-"));
  const goals = createGoalStore(path.join(dir, "goals.sqlite"));
  t.after(() => {
    goals.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const notified = [];
  const runner = createDeterministicRunner({
    goalsStore: goals,
    clock: () => now,
    onNotify: (instanceId, msg) => notified.push({ instanceId, msg }),
  });

  const timerRes = await runner.run("eve", "Set a timer for 2 minutes");
  assert.equal(timerRes.ok, true);
  assert.equal(timerRes.kind, "timer");
  assert.equal(timerRes.tier, 0);
  assert.equal(goals.dueGoals("eve", { now }).length, 0);

  now += 120_000;
  const fired = runner.tickDue("eve");
  assert.equal(fired.length, 1);
  assert.equal(notified.length, 1);
  assert.match(notified[0].msg, /timer/i);

  const remRes = await runner.run("eve", "Remind me in 30 seconds to stretch");
  assert.equal(remRes.ok, true);
  assert.equal(remRes.kind, "reminder");
  assert.match(remRes.title, /stretch/i);
  now += 30_000;
  assert.equal(runner.tickDue("eve").length, 1);
});

test("deterministic runner routes safe companion behavior commands and system queries without LLM", async () => {
  const calls = [];
  const runner = createDeterministicRunner({
    onCompanionAction: (instanceId, action) => calls.push({ instanceId, action }),
    readSystemMetric: metric => ({ metric, value: metric === "battery" ? "82%" : "4.2 GB free" }),
  });

  assert.equal((await runner.run("eve", "go to sleep")).ok, true);
  assert.equal((await runner.run("eve", "wake up")).ok, true);
  assert.equal((await runner.run("eve", "follow me")).ok, true);
  assert.equal((await runner.run("eve", "guard")).ok, true);
  assert.equal((await runner.run("eve", "stop")).ok, true);
  assert.deepEqual(calls.map(c => c.action.kind), ["lifecycle", "lifecycle", "placement", "placement", "stop"]);

  const bat = await runner.run("eve", "battery");
  assert.equal(bat.ok, true);
  assert.equal(bat.value, "82%");

  const freeform = await runner.run("eve", "write an essay about aerodynamics");
  assert.equal(freeform.ok, false);
  assert.equal(freeform.tier, 2);
});

test("deterministic runner gates open_app strictly behind exact allowlist and supervisor authorization", async () => {
  const launched = [];
  const runner = createDeterministicRunner({
    allowedApps: {
      notepad: "C:\\Windows\\System32\\notepad.exe",
      calculator: "C:\\Windows\\System32\\calc.exe",
    },
    authorize: async (instanceId, action) => {
      if (instanceId === "shinchan") return { ok: false, reason: "capability-disabled" };
      return { ok: true };
    },
    launchApp: async target => {
      launched.push(target);
      return { ok: true, pid: 1234 };
    },
  });

  // Authorized allowlisted launch succeeds
  const ok = await runner.run("eve", "open notepad");
  assert.equal(ok.ok, true);
  assert.deepEqual(launched, ["C:\\Windows\\System32\\notepad.exe"]);

  // Classic character denied by supervisor
  const denied = await runner.run("shinchan", "open notepad");
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "capability-disabled");
  assert.equal(launched.length, 1);

  // Unknown app NEVER launched
  const unknown = await runner.run("eve", "open powershell");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.tier, 2);
  assert.equal(launched.length, 1);

  // Command injection attempt inside app name NEVER matched
  const inj = await runner.run("eve", "open notepad && calc.exe");
  assert.equal(inj.ok, false);
  assert.equal(launched.length, 1);
});
