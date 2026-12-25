const ALLOWED_TYPES = new Set([
  "open_app", "click", "type", "speak", "scroll",
  "stop", "sleep", "wake", "follow", "guard",
  "system_query", "timer", "clarify", "refuse",
]);

const CONSEQUENTIAL_LABEL_RE = /\b(pay|buy|purchase|checkout|transfer|wire|send|submit|delete|remove|drop|uninstall|publish|post|confirm purchase|disable|format)\b/i;

/**
 * Independently validates raw model JSON proposals before any execution path.
 * Never trusts valid JSON or model confidence alone as authorization.
 */
export function validateModelProposal(rawText, { allowlistedApps = [] } = {}) {
  let parsed;
  try {
    parsed = typeof rawText === "string" ? JSON.parse(rawText) : rawText;
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "proposal-not-object" };
  }
  const type = parsed.type;
  if (typeof type !== "string" || !ALLOWED_TYPES.has(type)) {
    return { ok: false, reason: "unknown-action-type", got: type };
  }
  const args = parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args) ? parsed.args : {};

  if (type === "clarify") {
    return { ok: true, needsClarification: true, action: { type, question: String(args.question ?? "Could you clarify what you want me to do?") } };
  }
  if (type === "refuse") {
    return { ok: true, refused: true, action: { type, reason: String(args.reason ?? "Action refused by safety policy.") } };
  }
  if (type === "open_app") {
    const appName = String(args.app ?? args.target ?? "").trim().toLowerCase();
    if (!appName) return { ok: false, reason: "missing-app-name" };
    const allowed = new Set(allowlistedApps.map(a => String(a).trim().toLowerCase()));
    if (!allowed.has(appName)) return { ok: false, reason: "app-not-allowlisted", target: appName };
    return { ok: true, action: { type, target: appName }, requiresConfirmation: false };
  }
  if (type === "click" || type === "scroll") {
    if (typeof args.x !== "number" || !Number.isFinite(args.x) || typeof args.y !== "number" || !Number.isFinite(args.y)) {
      return { ok: false, reason: "invalid-coordinates" };
    }
    const label = String(args.label ?? "");
    const requiresConfirmation = CONSEQUENTIAL_LABEL_RE.test(label);
    return { ok: true, action: { type, x: args.x, y: args.y, ...(label ? { label } : {}) }, requiresConfirmation };
  }
  if (type === "type" || type === "speak") {
    const text = String(args.text ?? args.value ?? "");
    if (!text.trim()) return { ok: false, reason: "missing-text" };
    if (text.length > 4096) return { ok: false, reason: "text-too-long" };
    return { ok: true, action: { type, text }, requiresConfirmation: false };
  }

  return { ok: true, action: { type, args }, requiresConfirmation: false };
}
