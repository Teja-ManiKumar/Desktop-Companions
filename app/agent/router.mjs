const EXACT_ROUTES = new Map([
  ["stop", Object.freeze({ type: "done", summary: "Stopped by user.", kind: "stop" })],
  ["cancel", Object.freeze({ type: "done", summary: "Stopped by user.", kind: "stop" })],
  ["halt", Object.freeze({ type: "done", summary: "Stopped by user.", kind: "stop" })],
  ["sleep", Object.freeze({ kind: "lifecycle", state: "sleeping" })],
  ["go to sleep", Object.freeze({ kind: "lifecycle", state: "sleeping" })],
  ["wake", Object.freeze({ kind: "lifecycle", state: "waking" })],
  ["wake up", Object.freeze({ kind: "lifecycle", state: "waking" })],
  ["follow", Object.freeze({ kind: "placement", placement: "follow" })],
  ["follow me", Object.freeze({ kind: "placement", placement: "follow" })],
  ["guard", Object.freeze({ kind: "placement", placement: "guard" })],
  ["patrol", Object.freeze({ kind: "placement", placement: "guard" })],
  ["battery", Object.freeze({ kind: "system_query", metric: "battery" })],
  ["battery status", Object.freeze({ kind: "system_query", metric: "battery" })],
  ["ram", Object.freeze({ kind: "system_query", metric: "ram" })],
  ["memory usage", Object.freeze({ kind: "system_query", metric: "ram" })],
  ["time", Object.freeze({ kind: "system_query", metric: "time" })],
  ["what time is it", Object.freeze({ kind: "system_query", metric: "time" })],
]);

function resolveAlias(aliases, name) {
  if (typeof aliases !== "object" || aliases === null || Array.isArray(aliases)) {
    return null;
  }
  const needle = name.toLowerCase();
  for (const [key, value] of Object.entries(aliases)) {
    if (key.trim().toLowerCase() === needle && typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}

export function routeIntent(text, aliases = {}) {
  if (typeof text !== "string") {
    return { tier: 2, reason: "needs-reasoning" };
  }

  const normalized = text.trim().replace(/\s+/g, " ").toLowerCase();
  if (normalized.length === 0) {
    return { tier: 2, reason: "needs-reasoning" };
  }

  const exactKey = normalized.replace(/[!?.,]+$/, "").trim();
  const exactAction = EXACT_ROUTES.get(exactKey);
  if (exactAction !== undefined) {
    return { tier: 0, action: exactAction, matched: exactKey };
  }

  const openMatch = /^open\s+(.+)$/.exec(normalized);
  if (openMatch) {
    const aliasName = openMatch[1].trim();
    const target = resolveAlias(aliases, aliasName);
    if (target === null) {
      return { tier: 2, reason: "unknown-app-alias" };
    }
    return {
      tier: 0,
      action: Object.freeze({ type: "open_app", target }),
      matched: `open ${aliasName}`,
    };
  }

  return { tier: 2, reason: "needs-reasoning" };
}

/**
 * Strips router-only metadata (`kind`) so Tier 0 `done` actions match `validateAction`.
 */
export function toContractAction(action) {
  if (!action || typeof action !== "object" || typeof action.type !== "string") return null;
  if (action.type === "done") return { type: "done", summary: String(action.summary ?? "") };
  return action;
}
