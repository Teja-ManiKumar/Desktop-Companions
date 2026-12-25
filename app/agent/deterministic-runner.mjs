import { routeIntent } from "./router.mjs";

const UNIT_MS = Object.freeze({
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
});

const TIMER_RE = /^(?:set\s+(?:a\s+)?timer\s+for|start\s+(?:a\s+)?timer\s+for|timer(?:\s+for)?)\s+(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\b(?:\s+(?:for|to|called)\s+(.+))?$/i;
const REMINDER_RE = /^remind\s+me\s+in\s+(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\s+(?:to\s+)?(.+)$/i;

function parseDurationMs(amountStr, unitStr) {
  const amount = Number(amountStr);
  const mult = UNIT_MS[unitStr.toLowerCase()];
  if (!Number.isFinite(amount) || amount <= 0 || !mult) return null;
  const ms = Math.round(amount * mult);
  if (ms <= 0 || ms > 30 * 86_400_000) return null;
  return ms;
}

/**
 * Tier 0 deterministic command runner. Handles timers, reminders, safe
 * companion behaviors, system queries, and allowlisted app launching without
 * any LLM or optional AI memory dependency.
 */
export function createDeterministicRunner({
  goalsStore = null,
  getGoalsStore = () => goalsStore,
  allowedApps = {},
  clock = () => Date.now(),
  authorize = async () => ({ ok: true }),
  launchApp = async () => ({ ok: false, reason: "launcher-not-configured" }),
  onCompanionAction = () => {},
  onNotify = () => {},
  readSystemMetric = metric => ({
    metric,
    value: metric === "time" ? new Date(clock()).toLocaleTimeString() : "unavailable",
  }),
} = {}) {
  const safeAliases = Object.create(null);
  for (const [k, v] of Object.entries(allowedApps)) {
    if (typeof k === "string" && typeof v === "string" && k.trim() && v.trim()) {
      safeAliases[k.trim().toLowerCase()] = v.trim();
    }
  }

  async function run(instanceId, rawText) {
    if (typeof instanceId !== "string" || !instanceId.trim()) {
      return { ok: false, tier: 0, reason: "invalid-instance-id" };
    }
    const text = typeof rawText === "string" ? rawText.trim() : "";
    if (!text) return { ok: false, tier: 2, reason: "empty-command" };

    // 1. Timers (standalone operational goals — zero memory or LLM required)
    const timerMatch = TIMER_RE.exec(text);
    if (timerMatch) {
      const durationMs = parseDurationMs(timerMatch[1], timerMatch[2]);
      if (!durationMs) return { ok: false, tier: 0, reason: "invalid-duration" };
      const label = timerMatch[3]?.trim() || `Timer (${timerMatch[1]} ${timerMatch[2]})`;
      const store = getGoalsStore();
      if (!store) return { ok: false, tier: 0, reason: "goals-store-unavailable" };
      const dueAt = clock() + durationMs;
      const goal = store.create({
        companionInstanceId: instanceId,
        kind: "timer",
        title: label,
        trigger: { dueAt },
      });
      store.transition(instanceId, goal.id, "active");
      return { ok: true, tier: 0, kind: "timer", title: label, goalId: goal.id, dueAt };
    }

    // 2. Reminders (standalone operational goals — zero memory or LLM required)
    const remMatch = REMINDER_RE.exec(text);
    if (remMatch) {
      const durationMs = parseDurationMs(remMatch[1], remMatch[2]);
      if (!durationMs) return { ok: false, tier: 0, reason: "invalid-duration" };
      const title = remMatch[3].trim();
      const store = getGoalsStore();
      if (!store) return { ok: false, tier: 0, reason: "goals-store-unavailable" };
      const dueAt = clock() + durationMs;
      const goal = store.create({
        companionInstanceId: instanceId,
        kind: "reminder",
        title,
        trigger: { dueAt },
      });
      store.transition(instanceId, goal.id, "active");
      return { ok: true, tier: 0, kind: "reminder", title, goalId: goal.id, dueAt };
    }

    // 3. Existing Tier 0 router (stop, sleep, wake, follow, guard, open_app, system_query)
    const routed = routeIntent(text, safeAliases);
    if (routed.tier !== 0) {
      return { ok: false, tier: routed.tier, reason: routed.reason };
    }

    const action = routed.action;
    if (action?.type === "open_app") {
      // Exact allowlist verification (never launch an arbitrary string)
      const allowedValues = new Set(Object.values(safeAliases));
      if (!allowedValues.has(action.target)) {
        return { ok: false, tier: 0, reason: "app-not-allowlisted" };
      }
      const auth = await authorize(instanceId, action);
      if (!auth?.ok) {
        return { ok: false, tier: 0, reason: auth?.reason ?? "unauthorized" };
      }
      const launched = await launchApp(action.target, { instanceId });
      return { ...launched, tier: 0, kind: "open_app", target: action.target };
    }

    if (action?.kind === "system_query") {
      const reading = readSystemMetric(action.metric);
      return { ok: true, tier: 0, kind: "system_query", ...reading };
    }

    if (action?.kind === "stop" || action?.type === "done") {
      onCompanionAction(instanceId, { kind: "stop", summary: action.summary ?? "Stopped by user." });
      return { ok: true, tier: 0, kind: "stop", matched: routed.matched };
    }

    onCompanionAction(instanceId, action);
    return { ok: true, tier: 0, kind: action.kind, action, matched: routed.matched };
  }

  function tickDue(instanceId) {
    const store = getGoalsStore();
    if (!store) return [];
    const due = store.dueGoals(instanceId, { now: clock() });
    const fired = [];
    for (const goal of due) {
      const message = goal.kind === "timer"
        ? `Timer finished: ${goal.title}`
        : `Reminder: ${goal.title}`;
      if (goal.status === "pending") {
        store.transition(instanceId, goal.id, "active");
      }
      store.transition(instanceId, goal.id, "completed", { checkpoint: { summary: message } });
      onNotify(instanceId, message, goal);
      fired.push({ id: goal.id, kind: goal.kind, title: goal.title, message });
    }
    return fired;
  }

  return { run, tickDue };
}
