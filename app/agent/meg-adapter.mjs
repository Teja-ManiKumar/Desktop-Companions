function isSubset(requested, parent) {
  if (parent === "*") return true;
  if (!Array.isArray(parent)) return true;
  // Final review #1: fail closed when parent restricts scope and child omits/nulls it.
  if (!Array.isArray(requested)) return false;
  const allowed = new Set(parent.map(x => String(x).toLowerCase()));
  return requested.every(item => allowed.has(String(item).toLowerCase()));
}

/**
 * Optional MEG specialist-agent delegation adapter. Zero coupling to MEG
 * internals, enforces Guide mode read-only, prevents scope escalation beyond
 * the parent task, and handles missing MEG gracefully.
 */
export function createMegAdapter({
  detect = async () => ({ available: false }),
  invoke = null,
} = {}) {
  async function checkAvailability() {
    try {
      const res = await detect();
      return res?.available ? { available: true, version: res.version ?? "unknown" } : { available: false };
    } catch {
      return { available: false };
    }
  }

  async function delegate({
    executionMode = "guide",
    task,
    parentScope = {},
    requestedScope = {},
    signal,
    onProgress = () => {},
  } = {}) {
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    if (executionMode === "guide") {
      return { ok: false, reason: "guide-mode-read-only" };
    }
    if (executionMode === "dry-run") {
      return { ok: true, simulated: true, task };
    }
    if (executionMode !== "drive") {
      return { ok: false, reason: "invalid-execution-mode" };
    }
    if (
      !isSubset(requestedScope.allowedApps, parentScope.allowedApps) ||
      !isSubset(requestedScope.allowedActions, parentScope.allowedActions)
    ) {
      return { ok: false, reason: "scope-escalation-blocked" };
    }
    const avail = await checkAvailability();
    if (!avail.available || !invoke) {
      return { ok: false, reason: "meg-unavailable" };
    }
    try {
      onProgress({ state: "delegating", task });
      const res = await invoke({ task, scope: requestedScope, signal, onProgress });
      return { ...res, ok: Boolean(res?.ok) };
    } catch (err) {
      return { ok: false, reason: err?.message ?? String(err) };
    }
  }

  return { checkAvailability, delegate };
}
