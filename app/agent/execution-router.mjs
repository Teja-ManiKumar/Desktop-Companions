export const BACKEND_ORDER = Object.freeze([
  "deterministic",
  "uia",
  "browser_dom",
  "win32",
  "vision",
]);

/**
 * Unified execution router preferring deterministic -> UIA -> browser DOM ->
 * native Win32 -> vision-grounded interaction. Every backend execution is
 * unconditionally gated through the trusted safety supervisor.
 */
export function createExecutionRouter({ supervisor, backends = {} } = {}) {
  if (!supervisor || typeof supervisor.evaluate !== "function") {
    throw new TypeError("supervisor with evaluate() is required");
  }

  async function execute(ctx, req = {}) {
    const available = Array.isArray(req.availableBackends) && req.availableBackends.length > 0
      ? req.availableBackends
      : Object.keys(backends);
    const chosen = BACKEND_ORDER.find(b => available.includes(b) && typeof backends[b] === "function");
    if (!chosen) {
      return { ok: false, reason: "no-authorized-backend" };
    }

    const decision = supervisor.evaluate(ctx, {
      ...req,
      source: chosen,
      visionVerified: req.visionVerified === true,
    });
    if (!decision || decision.decision !== "allow") {
      return {
        ok: false,
        backend: chosen,
        decision: decision?.decision ?? "deny",
        reason: decision?.reason ?? "denied",
      };
    }

    const res = await backends[chosen](req.action, { ctx, req });
    return { ...res, backend: chosen };
  }

  return { execute, BACKEND_ORDER };
}
