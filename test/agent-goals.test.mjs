import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { GOAL_KINDS, GOAL_STATUSES, createGoalStore } from "../app/agent/goals-store.mjs";

function withTempDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), "dc-goals-test-"));
  const dbPath = join(dir, "goals.sqlite");
  try {
    return fn(dbPath, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("exports frozen GOAL_STATUSES and GOAL_KINDS constants", () => {
  assert.ok(Object.isFrozen(GOAL_STATUSES));
  assert.deepEqual(GOAL_STATUSES, [
    "pending",
    "active",
    "waiting_event",
    "paused",
    "completed",
    "failed",
    "canceled",
    "uncertain",
  ]);

  assert.ok(Object.isFrozen(GOAL_KINDS));
  assert.deepEqual(GOAL_KINDS, ["timer", "reminder", "event_watch", "task"]);
});

test("goals-store has zero dependency on app/memory/", () => {
  const source = readFileSync(
    new URL("../app/agent/goals-store.mjs", import.meta.url),
    "utf8",
  );
  const staticImports = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
  const dynamicImports = [...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map(
    (m) => m[1],
  );
  const requires = [...source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)].map(
    (m) => m[1],
  );
  for (const spec of [...staticImports, ...dynamicImports, ...requires]) {
    assert.doesNotMatch(spec, /memory/i);
  }
});

test("creates timer, reminder, event_watch, and task goals without memory module", () => {
  const store = createGoalStore(":memory:");
  try {
    const timer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Tea timer",
      trigger: { dueAt: 1000 },
      budget: { maxRetries: 1 },
      checkpoint: { step: 0, summary: "armed" },
    });
    const reminder = store.create({
      companionInstanceId: "eve-1",
      kind: "reminder",
      title: "Stand up",
      trigger: { dueAt: 2000 },
    });
    const watch = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "Watch build done",
      trigger: { eventType: "build.done", source: "ci" },
    });
    const task = store.create({
      companionInstanceId: "eve-1",
      kind: "task",
      title: "Organize notes",
    });

    assert.equal(timer.kind, "timer");
    assert.equal(timer.status, "pending");
    assert.equal(timer.companionInstanceId, "eve-1");
    assert.equal(timer.requiresConfirmation, false);
    assert.equal(timer.inFlightAction, null);
    assert.deepEqual(timer.trigger, { dueAt: 1000 });
    assert.deepEqual(timer.budget, { maxRetries: 1 });
    assert.deepEqual(timer.checkpoint, { step: 0, summary: "armed" });
    assert.equal(typeof timer.createdAt, "number");
    assert.equal(typeof timer.updatedAt, "number");

    assert.equal(reminder.kind, "reminder");
    assert.equal(watch.kind, "event_watch");
    assert.equal(task.kind, "task");

    assert.equal(store.list("eve-1").length, 4);
    assert.equal(store.list("eve-1", { status: "pending" }).length, 4);
    assert.equal(store.list("eve-1", { status: "active" }).length, 0);

    assert.throws(
      () => store.create({ companionInstanceId: "eve-1", kind: "bogus", title: "Nope" }),
      /invalid-kind/,
    );
    assert.throws(
      () => store.create({ companionInstanceId: "", kind: "task", title: "Nope" }),
      /ownership-denied/,
    );
  } finally {
    store.close();
  }
});

test("enforces valid and invalid state machine transitions", () => {
  const store = createGoalStore(":memory:");
  try {
    const g1 = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Lifecycle 1" });
    assert.throws(() => store.transition("eve-1", g1.id, "completed"), /invalid-transition/);
    assert.throws(() => store.transition("eve-1", g1.id, "unknown"), /invalid-transition/);

    let cur = store.transition("eve-1", g1.id, "active");
    assert.equal(cur.status, "active");
    cur = store.transition("eve-1", g1.id, "waiting_event");
    assert.equal(cur.status, "waiting_event");
    cur = store.transition("eve-1", g1.id, "paused");
    assert.equal(cur.status, "paused");
    cur = store.transition("eve-1", g1.id, "active");
    assert.equal(cur.status, "active");
    cur = store.transition("eve-1", g1.id, "completed", {
      checkpoint: { step: 3, summary: "done" },
    });
    assert.equal(cur.status, "completed");
    assert.deepEqual(cur.checkpoint, { step: 3, summary: "done" });

    assert.throws(() => store.transition("eve-1", g1.id, "active"), /invalid-transition/);
    assert.throws(() => store.transition("eve-1", g1.id, "paused"), /invalid-transition/);
    assert.throws(() => store.transition("eve-1", g1.id, "canceled"), /invalid-transition/);

    const g2 = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Lifecycle 2" });
    store.transition("eve-1", g2.id, "active");
    store.transition("eve-1", g2.id, "failed");
    assert.throws(() => store.transition("eve-1", g2.id, "active"), /invalid-transition/);

    const g3 = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Lifecycle 3" });
    store.transition("eve-1", g3.id, "canceled");
    assert.throws(() => store.transition("eve-1", g3.id, "active"), /invalid-transition/);

    const g4 = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Lifecycle 4" });
    store.transition("eve-1", g4.id, "active");
    const unc = store.transition("eve-1", g4.id, "uncertain");
    assert.equal(unc.status, "uncertain");
    assert.equal(unc.requiresConfirmation, true);
    const resolved = store.transition("eve-1", g4.id, "paused");
    assert.equal(resolved.status, "paused");
    assert.equal(resolved.requiresConfirmation, false);
  } finally {
    store.close();
  }
});

test("enforces strict companion instance ownership isolation", () => {
  const store = createGoalStore(":memory:");
  try {
    const eve1Goal = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Eve 1 timer",
      trigger: { dueAt: 500 },
    });
    const eve2Goal = store.create({
      companionInstanceId: "eve-2",
      kind: "timer",
      title: "Eve 2 timer",
      trigger: { dueAt: 500 },
    });
    store.transition("eve-2", eve2Goal.id, "active");

    assert.equal(store.get("eve-1", eve2Goal.id), null);
    assert.deepEqual(
      store.list("eve-1").map((g) => g.id),
      [eve1Goal.id],
    );
    assert.throws(() => store.transition("eve-1", eve2Goal.id, "paused"), /ownership-denied/);
    assert.throws(
      () => store.markInFlight("eve-1", eve2Goal.id, { action: "hijack" }),
      /ownership-denied/,
    );
    assert.throws(
      () => store.clearInFlight("eve-1", eve2Goal.id, { summary: "hijack" }),
      /ownership-denied/,
    );
    assert.equal(store.remove("eve-1", eve2Goal.id), false);

    store.suspendAll("eve-1");
    assert.equal(store.get("eve-2", eve2Goal.id)?.status, "active");

    assert.throws(() => store.get("", eve1Goal.id), /ownership-denied/);
    assert.throws(() => store.list(null), /ownership-denied/);
  } finally {
    store.close();
  }
});

test("crash-safe restart recovery transitions in-flight goals to uncertain on real file DB", () => {
  withTempDb((dbPath) => {
    const store1 = createGoalStore(dbPath);
    const inFlight = store1.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Open report",
      trigger: { dueAt: 100 },
      checkpoint: { step: 2, summary: "about to open" },
    });
    store1.transition("eve-1", inFlight.id, "active");
    store1.markInFlight("eve-1", inFlight.id, {
      action: "shell.open",
      target: "report.pdf",
    });

    const cleanActive = store1.create({
      companionInstanceId: "eve-1",
      kind: "task",
      title: "Clean active goal",
    });
    store1.transition("eve-1", cleanActive.id, "active");

    const waiting = store1.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "Waiting goal",
      trigger: { eventType: "file.saved" },
    });
    store1.transition("eve-1", waiting.id, "waiting_event");

    const otherInstance = store1.create({
      companionInstanceId: "eve-2",
      kind: "task",
      title: "Other instance in-flight",
    });
    store1.transition("eve-2", otherInstance.id, "active");
    store1.markInFlight("eve-2", otherInstance.id, { action: "notify" });

    const paused = store1.create({
      companionInstanceId: "eve-1",
      kind: "task",
      title: "Already paused",
    });
    store1.transition("eve-1", paused.id, "paused");

    store1.close();

    // Reopen fresh instance against the same SQLite file
    const store2 = createGoalStore(dbPath);
    try {
      const recovered = store2.resumeAfterRestart("eve-1");
      assert.equal(recovered.length, 3);

      const recInFlight = recovered.find((g) => g.id === inFlight.id);
      assert.ok(recInFlight);
      assert.equal(recInFlight.status, "uncertain");
      assert.equal(recInFlight.requiresConfirmation, true);
      assert.deepEqual(recInFlight.checkpoint, { step: 2, summary: "about to open" });
      assert.deepEqual(recInFlight.inFlightAction, {
        action: "shell.open",
        target: "report.pdf",
      });

      const recClean = recovered.find((g) => g.id === cleanActive.id);
      assert.equal(recClean.status, "active");
      assert.equal(recClean.requiresConfirmation, false);

      const recWaiting = recovered.find((g) => g.id === waiting.id);
      assert.equal(recWaiting.status, "waiting_event");

      // Must NOT appear in dueGoals after restart
      const due = store2.dueGoals("eve-1", {
        now: Number.MAX_SAFE_INTEGER,
        event: { type: "file.saved" },
      });
      assert.ok(!due.some((g) => g.id === inFlight.id));
      assert.ok(due.some((g) => g.id === waiting.id));

      // Verify other instance wasn't mutated by eve-1's restart
      assert.equal(store2.get("eve-2", otherInstance.id).status, "active");
    } finally {
      store2.close();
    }

    // Verify WAL mode was enabled for the file DB
    const raw = new DatabaseSync(dbPath);
    try {
      const row = raw.prepare("PRAGMA journal_mode").get();
      assert.equal(row.journal_mode.toLowerCase(), "wal");
    } finally {
      raw.close();
    }
  });
});

test("clearInFlight clears inFlightAction and updates checkpoint", () => {
  const store = createGoalStore(":memory:");
  try {
    const goal = store.create({
      companionInstanceId: "eve-1",
      kind: "task",
      title: "Action step",
      checkpoint: { step: 1, summary: "start" },
    });
    store.transition("eve-1", goal.id, "active");
    const inflight = store.markInFlight("eve-1", goal.id, { action: "write_note" });
    assert.deepEqual(inflight.inFlightAction, { action: "write_note" });

    const cleared = store.clearInFlight("eve-1", goal.id, {
      step: 2,
      summary: "verified ok",
    });
    assert.equal(cleared.inFlightAction, null);
    assert.deepEqual(cleared.checkpoint, { step: 2, summary: "verified ok" });
  } finally {
    store.close();
  }
});

test("dueGoals fires due timers/reminders and matching event watches, skips non-runnable states", () => {
  const store = createGoalStore(":memory:");
  try {
    const dueTimer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Due timer",
      trigger: { dueAt: 1000 },
    });
    const futureTimer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Future timer",
      trigger: { dueAt: 5000 },
    });
    const dueReminder = store.create({
      companionInstanceId: "eve-1",
      kind: "reminder",
      title: "Due reminder",
      trigger: { dueAt: 1500 },
    });
    store.transition("eve-1", dueReminder.id, "active");

    const pausedTimer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Paused timer",
      trigger: { dueAt: 100 },
    });
    store.transition("eve-1", pausedTimer.id, "paused");

    const uncertainTimer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Uncertain timer",
      trigger: { dueAt: 100 },
    });
    store.transition("eve-1", uncertainTimer.id, "active");
    store.transition("eve-1", uncertainTimer.id, "uncertain");

    const completedTimer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "Completed timer",
      trigger: { dueAt: 100 },
    });
    store.transition("eve-1", completedTimer.id, "active");
    store.transition("eve-1", completedTimer.id, "completed");

    const watchAny = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "Any build done",
      trigger: { eventType: "build.done" },
    });
    store.transition("eve-1", watchAny.id, "waiting_event");

    const watchCi = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "CI build done",
      trigger: { eventType: "build.done", source: "ci" },
    });
    store.transition("eve-1", watchCi.id, "waiting_event");

    const watchOther = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "Other event",
      trigger: { eventType: "mail.received" },
    });
    store.transition("eve-1", watchOther.id, "waiting_event");

    store.create({
      companionInstanceId: "eve-1",
      kind: "task",
      title: "Manual task",
    });

    const idsNoEvent = store.dueGoals("eve-1", { now: 2000 }).map((g) => g.id).sort();
    assert.deepEqual(idsNoEvent, [dueReminder.id, dueTimer.id].sort());

    const idsCiEvent = store
      .dueGoals("eve-1", { now: 2000, event: { type: "build.done", source: "ci" } })
      .map((g) => g.id)
      .sort();
    assert.deepEqual(idsCiEvent, [dueReminder.id, dueTimer.id, watchAny.id, watchCi.id].sort());

    const idsLocalEvent = store
      .dueGoals("eve-1", { now: 2000, event: { type: "build.done", source: "local" } })
      .map((g) => g.id)
      .sort();
    assert.deepEqual(idsLocalEvent, [dueReminder.id, dueTimer.id, watchAny.id].sort());

    assert.ok(!idsCiEvent.includes(futureTimer.id));
    assert.ok(!idsCiEvent.includes(pausedTimer.id));
    assert.ok(!idsCiEvent.includes(uncertainTimer.id));
    assert.ok(!idsCiEvent.includes(completedTimer.id));
    assert.ok(!idsCiEvent.includes(watchOther.id));
  } finally {
    store.close();
  }
});

test("suspendAll pauses active and waiting_event goals without deleting them", () => {
  const store = createGoalStore(":memory:");
  try {
    const active = store.create({ companionInstanceId: "eve-1", kind: "task", title: "A" });
    store.transition("eve-1", active.id, "active");

    const waiting = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "W",
      trigger: { eventType: "x" },
    });
    store.transition("eve-1", waiting.id, "waiting_event");

    const pending = store.create({ companionInstanceId: "eve-1", kind: "task", title: "P" });
    const done = store.create({ companionInstanceId: "eve-1", kind: "task", title: "D" });
    store.transition("eve-1", done.id, "active");
    store.transition("eve-1", done.id, "completed");

    const count = store.suspendAll("eve-1");
    assert.equal(count, 2);
    assert.equal(store.list("eve-1").length, 4);
    assert.equal(store.get("eve-1", active.id).status, "paused");
    assert.equal(store.get("eve-1", waiting.id).status, "paused");
    assert.equal(store.get("eve-1", pending.id).status, "pending");
    assert.equal(store.get("eve-1", done.id).status, "completed");
  } finally {
    store.close();
  }
});

test("redacts sensitive values in title, note, checkpoint.summary, and inFlightAction on disk", () => {
  withTempDb((dbPath) => {
    const secret = "sk-testsecret0123456789abcdef";
    const store = createGoalStore(dbPath);
    const goal = store.create({
      companionInstanceId: "eve-1",
      kind: "reminder",
      title: `Rotate key ${secret}`,
      trigger: { dueAt: 1000, note: `Backup ${secret}` },
      checkpoint: { step: 1, summary: `Used ${secret}` },
    });
    store.transition("eve-1", goal.id, "active");
    store.markInFlight("eve-1", goal.id, { summary: `Sending ${secret}` });
    store.close();

    const raw = new DatabaseSync(dbPath);
    try {
      const row = raw.prepare("SELECT * FROM goals WHERE id = ?").get(goal.id);
      assert.ok(!row.title.includes(secret));
      assert.ok(row.title.includes("[REDACTED_KEY]"));
      assert.ok(!row.trigger_json.includes(secret));
      assert.ok(!row.checkpoint_json.includes(secret));
      assert.ok(!row.in_flight_action_json.includes(secret));
    } finally {
      raw.close();
    }
  });
});

test("remove deletes owned goal and close is idempotent", () => {
  const store = createGoalStore(":memory:");
  const goal = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Temp" });
  assert.equal(store.remove("eve-1", goal.id), true);
  assert.equal(store.remove("eve-1", goal.id), false);
  assert.equal(store.get("eve-1", goal.id), null);
  store.close();
  store.close();
});

test("redactValue redacts shared DAG references, handles circular refs, and serializes Dates", () => {
  withTempDb((dbPath) => {
    const secret = "sk-sharedref0123456789abcdef";
    const shared = { note: `key=${secret}` };
    const circular = { label: `tok=${secret}` };
    circular.self = circular;
    const timestamp = new Date("2026-12-25T12:00:00.000Z");

    const store = createGoalStore(dbPath);
    let goal;
    try {
      goal = store.create({
        companionInstanceId: "eve-1",
        kind: "task",
        title: "Shared ref redaction",
        checkpoint: { a: shared, b: shared, circular, at: timestamp },
      });
    } finally {
      store.close();
    }

    assert.equal(goal.checkpoint.a.note, "key=[REDACTED_KEY]");
    assert.equal(goal.checkpoint.b.note, "key=[REDACTED_KEY]");
    assert.equal(goal.checkpoint.circular.label, "tok=[REDACTED_KEY]");
    assert.equal(goal.checkpoint.circular.self, "[Circular]");
    assert.equal(goal.checkpoint.at, "2026-12-25T12:00:00.000Z");

    const raw = new DatabaseSync(dbPath);
    try {
      const row = raw.prepare("SELECT checkpoint_json FROM goals WHERE id = ?").get(goal.id);
      assert.ok(!row.checkpoint_json.includes(secret));
      assert.ok(row.checkpoint_json.includes('"[Circular]"'));
      assert.ok(row.checkpoint_json.includes("2026-12-25T12:00:00.000Z"));
    } finally {
      raw.close();
    }
  });
});

test("dueGoals excludes goals with in-flight actions until cleared", () => {
  const store = createGoalStore(":memory:");
  try {
    const timer = store.create({
      companionInstanceId: "eve-1",
      kind: "timer",
      title: "In-flight timer",
      trigger: { dueAt: 100 },
    });
    store.transition("eve-1", timer.id, "active");
    store.markInFlight("eve-1", timer.id, { action: "notify" });

    assert.deepEqual(store.dueGoals("eve-1", { now: 1000 }), []);

    store.clearInFlight("eve-1", timer.id, { step: 1, summary: "retryable" });
    assert.deepEqual(
      store.dueGoals("eve-1", { now: 1000 }).map((g) => g.id),
      [timer.id],
    );
  } finally {
    store.close();
  }
});

test("markInFlight restricts status to active/waiting_event and rejects null/undefined", () => {
  const store = createGoalStore(":memory:");
  try {
    const gPending = store.create({ companionInstanceId: "eve-1", kind: "task", title: "P" });
    assert.throws(
      () => store.markInFlight("eve-1", gPending.id, { action: "run" }),
      /invalid-transition/,
    );

    const gPaused = store.create({ companionInstanceId: "eve-1", kind: "task", title: "Pa" });
    store.transition("eve-1", gPaused.id, "paused");
    assert.throws(
      () => store.markInFlight("eve-1", gPaused.id, { action: "run" }),
      /invalid-transition/,
    );

    const gActive = store.create({ companionInstanceId: "eve-1", kind: "task", title: "A" });
    store.transition("eve-1", gActive.id, "active");
    assert.throws(() => store.markInFlight("eve-1", gActive.id, null), TypeError);
    assert.throws(() => store.markInFlight("eve-1", gActive.id, undefined), TypeError);

    const marked = store.markInFlight("eve-1", gActive.id, { action: "open" });
    assert.deepEqual(marked.inFlightAction, { action: "open" });

    const gWaiting = store.create({
      companionInstanceId: "eve-1",
      kind: "event_watch",
      title: "W",
      trigger: { eventType: "ev" },
    });
    store.transition("eve-1", gWaiting.id, "waiting_event");
    assert.deepEqual(
      store.markInFlight("eve-1", gWaiting.id, { action: "check" }).inFlightAction,
      { action: "check" },
    );

    const gUncertain = store.create({ companionInstanceId: "eve-1", kind: "task", title: "U" });
    store.transition("eve-1", gUncertain.id, "active");
    store.transition("eve-1", gUncertain.id, "uncertain");
    assert.throws(
      () => store.markInFlight("eve-1", gUncertain.id, { action: "retry" }),
      /invalid-transition/,
    );

    const gDone = store.create({ companionInstanceId: "eve-1", kind: "task", title: "D" });
    store.transition("eve-1", gDone.id, "active");
    store.transition("eve-1", gDone.id, "completed");
    assert.throws(
      () => store.markInFlight("eve-1", gDone.id, { action: "late" }),
      /invalid-transition/,
    );
  } finally {
    store.close();
  }
});

test("clearInFlight rejects terminal statuses", () => {
  const store = createGoalStore(":memory:");
  try {
    for (const terminal of ["completed", "failed", "canceled"]) {
      const g = store.create({ companionInstanceId: "eve-1", kind: "task", title: terminal });
      if (terminal !== "canceled") {
        store.transition("eve-1", g.id, "active");
      }
      store.transition("eve-1", g.id, terminal);
      assert.throws(
        () => store.clearInFlight("eve-1", g.id, { summary: "late clear" }),
        /invalid-transition/,
      );
    }
  } finally {
    store.close();
  }
});
