import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTION_TYPES,
  DEFAULT_SHORTCUTS,
  EXECUTION_MODES,
  GUIDE_ALLOWED_ACTIONS,
  validateAction,
  validateBudget,
  validateEvent,
  validateExecutionContext,
} from "../app/agent/contracts.mjs";
import { createBus } from "../app/agent/bus.mjs";

const DISPLAYS = [
  { x: -1920, y: 0, width: 1920, height: 1080 }, // secondary monitor left of primary
  { x: 0, y: 0, width: 2560, height: 1440 },    // primary monitor
];

const ABOVE_DISPLAYS = [
  { x: 0, y: -1080, width: 1920, height: 1080 }, // secondary monitor above primary
  { x: 0, y: 0, width: 1920, height: 1080 },
];

function makeValidContext(overrides = {}) {
  return {
    companionInstanceId: "comp-1",
    taskId: "task-1",
    capabilityId: "computer-control",
    permissionVersion: 1,
    executionMode: "guide",
    inputLeaseId: null,
    deadline: 10_000,
    scope: {
      allowedApps: ["notepad.exe"],
      allowedActions: ["annotate", "speak", "done"],
      allowedDataDomains: ["screen"],
    },
    ...overrides,
  };
}

function makeValidEvent(overrides = {}) {
  return {
    v: 1,
    type: "agent.status",
    ts: 1_700_000_000_000,
    source: "planner",
    data: { state: "idle" },
    ...overrides,
  };
}

test("contract constants expose frozen expected values and safe shortcuts", () => {
  assert.deepEqual(EXECUTION_MODES, ["dry-run", "guide", "drive"]);
  assert.equal(Object.isFrozen(EXECUTION_MODES), true);

  assert.deepEqual(ACTION_TYPES, [
    "move",
    "click",
    "double_click",
    "type",
    "hotkey",
    "scroll",
    "open_app",
    "annotate",
    "speak",
    "ask_user",
    "delegate_meg",
    "wait_event",
    "done",
  ]);
  assert.equal(Object.isFrozen(ACTION_TYPES), true);

  assert.deepEqual(GUIDE_ALLOWED_ACTIONS, [
    "annotate",
    "speak",
    "ask_user",
    "wait_event",
    "done",
  ]);
  assert.equal(Object.isFrozen(GUIDE_ALLOWED_ACTIONS), true);

  for (const forbidden of [
    "move",
    "click",
    "double_click",
    "type",
    "hotkey",
    "scroll",
    "open_app",
    "delegate_meg",
  ]) {
    assert.equal(GUIDE_ALLOWED_ACTIONS.includes(forbidden), false, `${forbidden} must be blocked in guide mode`);
  }

  assert.equal(Object.isFrozen(DEFAULT_SHORTCUTS), true);
  assert.equal(DEFAULT_SHORTCUTS.pushToTalk, "Ctrl+Alt+K");
  assert.equal(DEFAULT_SHORTCUTS.emergencyStop, "Ctrl+Alt+Shift+X");

  const reserved = new Set([
    "Alt+Space",
    "Alt+Shift+Space",
    "Ctrl+Alt+Shift+Space",
    "Ctrl+Shift+Escape",
  ]);
  for (const shortcut of Object.values(DEFAULT_SHORTCUTS)) {
    assert.equal(reserved.has(shortcut), false, `${shortcut} collides with reserved shortcut`);
  }
});

test("validateAction accepts negative coordinates on secondary monitors and rejects invalid/out-of-bounds/empty displays", () => {
  // Left secondary monitor
  const leftClick = validateAction({ type: "click", x: -640, y: 400 }, DISPLAYS);
  assert.equal(leftClick.ok, true);
  assert.deepEqual(leftClick.action, { type: "click", x: -640, y: 400, button: "left" });
  assert.equal(Object.isFrozen(leftClick.action), true);

  // Above secondary monitor
  const aboveMove = validateAction({ type: "move", x: 500, y: -200 }, ABOVE_DISPLAYS);
  assert.equal(aboveMove.ok, true);
  assert.deepEqual(aboveMove.action, { type: "move", x: 500, y: -200 });

  // Double click with explicit button and informational label
  const dbl = validateAction(
    { type: "double_click", x: -1920, y: 0, button: "right", label: "Save" },
    DISPLAYS,
  );
  assert.equal(dbl.ok, true);
  assert.deepEqual(dbl.action, { type: "double_click", x: -1920, y: 0, button: "right", label: "Save" });

  // Scroll on primary monitor
  const scr = validateAction({ type: "scroll", x: 100, y: 200, dy: -120, dx: 10 }, DISPLAYS);
  assert.equal(scr.ok, true);
  assert.deepEqual(scr.action, { type: "scroll", x: 100, y: 200, dy: -120, dx: 10 });

  // Scroll without dx
  const scrNoDx = validateAction({ type: "scroll", x: 100, y: 200, dy: 60 }, DISPLAYS);
  assert.equal(scrNoDx.ok, true);
  assert.equal(scrNoDx.action.dy, 60);

  // Dead space between L-shaped displays (left monitor height is 1080, primary is 1440)
  assert.equal(validateAction({ type: "click", x: -100, y: 1200 }, DISPLAYS).ok, false);
  // Out of bounds beyond right/bottom edge (half-open bounds)
  assert.equal(validateAction({ type: "click", x: 2560, y: 100 }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "click", x: 100, y: 1440 }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "move", x: -1921, y: 100 }, DISPLAYS).ok, false);

  // Non-finite coordinates
  assert.equal(validateAction({ type: "move", x: Number.NaN, y: 100 }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "click", x: 100, y: Number.POSITIVE_INFINITY }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "scroll", x: 100, y: 100, dy: Number.NaN }, DISPLAYS).ok, false);

  // Fail closed when displays omitted or empty
  assert.deepEqual(validateAction({ type: "move", x: 10, y: 10 }), { ok: false, error: "no-displays" });
  assert.deepEqual(validateAction({ type: "click", x: 10, y: 10 }, []), { ok: false, error: "no-displays" });
  assert.deepEqual(validateAction({ type: "double_click", x: 10, y: 10 }, null), { ok: false, error: "no-displays" });
  assert.deepEqual(validateAction({ type: "scroll", x: 10, y: 10, dy: -1 }, []), { ok: false, error: "no-displays" });

  // Invalid button
  assert.equal(validateAction({ type: "click", x: 10, y: 10, button: "side" }, DISPLAYS).ok, false);
});

test("validateAction validates all non-coordinate actions and rejects unknown properties on every action", () => {
  const validCases = [
    [{ type: "move", x: 10, y: 20 }, { type: "move", x: 10, y: 20 }],
    [{ type: "click", x: 10, y: 20 }, { type: "click", x: 10, y: 20, button: "left" }],
    [{ type: "double_click", x: 10, y: 20 }, { type: "double_click", x: 10, y: 20, button: "left" }],
    [{ type: "type", text: "hello" }, { type: "type", text: "hello", submit: false }],
    [{ type: "type", text: "hi", submit: true }, { type: "type", text: "hi", submit: true }],
    [{ type: "hotkey", keys: ["Ctrl", "S"] }, { type: "hotkey", keys: ["Ctrl", "S"] }],
    [{ type: "scroll", x: 10, y: 20, dy: -5 }, { type: "scroll", x: 10, y: 20, dy: -5 }],
    [{ type: "open_app", target: "notepad.exe" }, { type: "open_app", target: "notepad.exe" }],
    [{ type: "annotate", x: -50, y: 20, width: 100, height: 40, text: "Click here" }, { type: "annotate", x: -50, y: 20, width: 100, height: 40, text: "Click here" }],
    [{ type: "speak", text: "Ready." }, { type: "speak", text: "Ready." }],
    [{ type: "ask_user", question: "Proceed?", reason: "irreversible" }, { type: "ask_user", question: "Proceed?", reason: "irreversible" }],
    [{ type: "delegate_meg", cwd: "C:\\repo", prompt: "fix lint" }, { type: "delegate_meg", cwd: "C:\\repo", prompt: "fix lint" }],
    [{ type: "wait_event", eventType: "window.changed", timeoutMs: 5000 }, { type: "wait_event", eventType: "window.changed", timeoutMs: 5000 }],
    [{ type: "done", summary: "Completed task" }, { type: "done", summary: "Completed task" }],
  ];

  for (const [input, expected] of validCases) {
    const res = validateAction(input, DISPLAYS);
    assert.equal(res.ok, true, `expected valid for ${input.type}: ${res.error}`);
    assert.deepEqual(res.action, expected);
    assert.equal(Object.isFrozen(res.action), true);

    const poisoned = validateAction({ ...input, shell: "rm -rf /" }, DISPLAYS);
    assert.equal(poisoned.ok, false, `expected unknown property rejected for ${input.type}`);
  }

  // Additional field validation edge cases
  assert.equal(validateAction({ type: "unknown" }, DISPLAYS).ok, false);
  assert.equal(validateAction(null, DISPLAYS).ok, false);
  assert.equal(validateAction([], DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "type", text: 123 }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "type", text: "ok", submit: "yes" }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "hotkey", keys: [] }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "hotkey", keys: [""] }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "open_app", target: "   " }, DISPLAYS).ok, false);
  assert.equal(validateAction({ type: "annotate", x: Number.NaN, y: 0, text: "x" }).ok, false);
  assert.equal(validateAction({ type: "annotate", x: 0, y: 0, width: -1, text: "x" }).ok, false);
  assert.equal(validateAction({ type: "speak", text: "" }).ok, false);
  assert.equal(validateAction({ type: "ask_user", question: "" }).ok, false);
  assert.equal(validateAction({ type: "delegate_meg", cwd: "", prompt: "x" }).ok, false);
  assert.equal(validateAction({ type: "delegate_meg", cwd: ".", prompt: "   " }).ok, false);
  assert.equal(validateAction({ type: "wait_event", eventType: "ev", timeoutMs: 0 }).ok, false);
  assert.equal(validateAction({ type: "wait_event", eventType: "ev", timeoutMs: -10 }).ok, false);
  assert.equal(validateAction({ type: "wait_event", eventType: "" }).ok, false);
  assert.equal(validateAction({ type: "done", summary: 42 }).ok, false);

  // Frozen nested hotkey array
  const hk = validateAction({ type: "hotkey", keys: ["Ctrl", "C"] });
  assert.equal(hk.ok, true);
  assert.equal(Object.isFrozen(hk.action.keys), true);
});

test("validateBudget accepts positive finite budgets and rejects zero, negative, NaN, and unknown keys", () => {
  const ok = validateBudget({ maxActions: 20, maxWallMs: 30_000, maxConsecutiveNoChange: 3 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.budget, { maxActions: 20, maxWallMs: 30_000, maxConsecutiveNoChange: 3 });
  assert.equal(Object.isFrozen(ok.budget), true);

  assert.equal(validateBudget({ maxActions: 0, maxWallMs: 1000, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: -1, maxWallMs: 1000, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1.5, maxWallMs: 1000, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: 0, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: -5, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: Number.NaN, maxConsecutiveNoChange: 1 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: 1000, maxConsecutiveNoChange: 0 }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: 1000, maxConsecutiveNoChange: Number.NaN }).ok, false);
  assert.equal(validateBudget({ maxActions: 1, maxWallMs: 1000, maxConsecutiveNoChange: 1, extra: true }).ok, false);
  assert.equal(validateBudget(null).ok, false);
});

test("validateExecutionContext validates fields, deadline, mode, scope, and rejects unknown fields", () => {
  const res = validateExecutionContext(makeValidContext(), 5_000);
  assert.equal(res.ok, true);
  assert.equal(Object.isFrozen(res.context), true);
  assert.equal(Object.isFrozen(res.context.scope), true);
  assert.equal(Object.isFrozen(res.context.scope.allowedApps), true);
  assert.equal(Object.isFrozen(res.context.scope.allowedActions), true);
  assert.equal(Object.isFrozen(res.context.scope.allowedDataDomains), true);

  const wildcard = validateExecutionContext(
    makeValidContext({
      executionMode: "drive",
      inputLeaseId: "lease-42",
      scope: { allowedApps: "*", allowedActions: ["click"], allowedDataDomains: ["screen"] },
    }),
    5_000,
  );
  assert.equal(wildcard.ok, true);
  assert.equal(wildcard.context.scope.allowedApps, "*");

  // Expired / equal deadline
  assert.equal(validateExecutionContext(makeValidContext({ deadline: 5_000 }), 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ deadline: 4_999 }), 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ deadline: Number.NaN }), 5_000).ok, false);

  // Invalid executionMode
  assert.equal(validateExecutionContext(makeValidContext({ executionMode: "yolo" }), 5_000).ok, false);

  // Invalid permissionVersion
  assert.equal(validateExecutionContext(makeValidContext({ permissionVersion: 0 }), 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ permissionVersion: 1.5 }), 5_000).ok, false);

  // Invalid inputLeaseId
  assert.equal(validateExecutionContext(makeValidContext({ inputLeaseId: "" }), 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ inputLeaseId: 123 }), 5_000).ok, false);

  // Missing / invalid scope
  const noScope = makeValidContext();
  delete noScope.scope;
  assert.equal(validateExecutionContext(noScope, 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ scope: { allowedApps: [], allowedActions: [], allowedDataDomains: [], extra: 1 } }), 5_000).ok, false);
  assert.equal(validateExecutionContext(makeValidContext({ scope: { allowedApps: "notepad", allowedActions: [], allowedDataDomains: [] } }), 5_000).ok, false);

  // Unknown top-level field
  assert.equal(validateExecutionContext(makeValidContext({ bypass: true }), 5_000).ok, false);
});

test("validateEvent enforces envelope contract", () => {
  const ok = validateEvent(makeValidEvent({ recipient: "comp-1", taskId: "task-1", scope: { app: "notepad" } }));
  assert.equal(ok.ok, true);

  assert.equal(validateEvent(makeValidEvent({ v: 2 })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ type: "" })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ ts: Number.NaN })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ source: "   " })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ data: null })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ data: [] })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ data: "text" })).ok, false);
  assert.equal(validateEvent(makeValidEvent({ extra: 1 })).ok, false);
});

test("createBus validates events, supports on/off/unsubscribe, and filters by recipient", () => {
  const bus = createBus();

  assert.throws(() => bus.emit({ v: 2, type: "x", ts: 1, source: "a", data: {} }), TypeError);
  assert.throws(() => bus.emit({ v: 1, type: "x", ts: 1, source: "a", data: "bad" }), TypeError);
  assert.throws(() => bus.emit(null), TypeError);

  const allSeen = [];
  const comp1Seen = [];
  const comp2Seen = [];

  const offAll = bus.on("ping", ev => allSeen.push(ev.data.n));
  const comp1Fn = ev => comp1Seen.push(ev.data.n);
  bus.on("ping", comp1Fn);
  bus.on("ping", ev => comp2Seen.push(ev.data.n), { recipient: "comp-2" });

  // Broadcast reaches everyone
  bus.emit(makeValidEvent({ type: "ping", data: { n: 1 } }));
  // Targeted to comp-2 reaches unfiltered + comp-2
  bus.emit(makeValidEvent({ type: "ping", recipient: "comp-2", data: { n: 2 } }));
  // Targeted to comp-1 reaches unfiltered, NOT comp-2
  bus.emit(makeValidEvent({ type: "ping", recipient: "comp-1", data: { n: 3 } }));

  assert.deepEqual(allSeen, [1, 2, 3]);
  assert.deepEqual(comp1Seen, [1, 2, 3]);
  assert.deepEqual(comp2Seen, [1, 2]);

  offAll();
  bus.off("ping", comp1Fn);
  bus.emit(makeValidEvent({ type: "ping", recipient: "comp-2", data: { n: 4 } }));

  assert.deepEqual(allSeen, [1, 2, 3]);
  assert.deepEqual(comp1Seen, [1, 2, 3]);
  assert.deepEqual(comp2Seen, [1, 2, 4]);

  // Recipient-filtered listener receives both targeted and broadcast
  const comp3Seen = [];
  bus.on("note", ev => comp3Seen.push(ev.data.msg), { recipient: "comp-3" });
  bus.emit(makeValidEvent({ type: "note", data: { msg: "broadcast" } }));
  bus.emit(makeValidEvent({ type: "note", recipient: "comp-3", data: { msg: "direct" } }));
  bus.emit(makeValidEvent({ type: "note", recipient: "comp-9", data: { msg: "other" } }));
  assert.deepEqual(comp3Seen, ["broadcast", "direct"]);
});

test("createBus enforces maxCount, maxBytes eviction, oversized rejection, recent, stats, and clear", () => {
  const countBus = createBus({ maxCount: 3, maxBytes: 100_000 });
  for (let i = 1; i <= 5; i += 1) {
    countBus.emit(makeValidEvent({ type: "tick", data: { i } }));
  }
  assert.equal(countBus.stats().count, 3);
  assert.deepEqual(countBus.recent(10).map(ev => ev.data.i), [3, 4, 5]);
  assert.deepEqual(countBus.recent(2).map(ev => ev.data.i), [4, 5]);
  assert.deepEqual(countBus.recent(0), []);

  // Byte eviction
  const sample = makeValidEvent({ type: "blob", data: { payload: "x".repeat(40) } });
  const sampleBytes = Buffer.byteLength(JSON.stringify(sample), "utf8");
  const maxBytes = sampleBytes * 2 + 5;
  const byteBus = createBus({ maxCount: 50, maxBytes });

  byteBus.emit(makeValidEvent({ type: "blob", data: { payload: "a".repeat(40) } }));
  byteBus.emit(makeValidEvent({ type: "blob", data: { payload: "b".repeat(40) } }));
  byteBus.emit(makeValidEvent({ type: "blob", data: { payload: "c".repeat(40) } }));

  const st = byteBus.stats();
  assert.equal(st.count, 2);
  assert.equal(st.bytes <= maxBytes, true);
  assert.deepEqual(byteBus.recent().map(ev => ev.data.payload[0]), ["b", "c"]);

  // Single oversized event throws RangeError and is not stored
  const oversized = makeValidEvent({ type: "blob", data: { payload: "z".repeat(maxBytes + 50) } });
  assert.throws(() => byteBus.emit(oversized), RangeError);
  assert.equal(byteBus.stats().count, 2);
  assert.equal(byteBus.stats().bytes, st.bytes);

  byteBus.clear();
  assert.deepEqual(byteBus.stats(), { count: 0, bytes: 0 });
  assert.deepEqual(byteBus.recent(), []);
});
