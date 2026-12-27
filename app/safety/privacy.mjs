export const DATA_CHANNELS = Object.freeze([
  "localScreen",
  "cloudScreen",
  "localAudio",
  "cloudAudio",
  "cloudText",
]);

const DATA_CHANNEL_SET = new Set(DATA_CHANNELS);

const OPENAI_KEY_RE = /\bsk-[A-Za-z0-9_-]{16,}/g;
const GOOGLE_KEY_RE = /\bAIza[A-Za-z0-9_-]{20,}/g;
const GITHUB_KEY_RE = /\bgh[po]_[A-Za-z0-9]{20,}/g;
const SLACK_KEY_RE = /\bxox[baprs]-[A-Za-z0-9-]{10,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const KV_SECRET_RE =
  /(["']?)\b(password|passwd|secret|token|api_?key|authorization|cookie|credential)\b\1\s*([=:])\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}]+)/gi;
const CARD_LIKE_RE = /\b(?:\d[ -]?){12,18}\d\b/g;

const PEM_BEGIN_PREFIX = "-----BEGIN ";
const PEM_END_PREFIX = "-----END ";
const PEM_SUFFIX = "-----";

/**
 * Linear-time PEM private key block redactor (avoids regex backtracking on
 * unclosed or repeated BEGIN headers).
 */
function redactPemBlocks(text) {
  let pos = 0;
  let result = "";
  while (pos < text.length) {
    const beginIdx = text.indexOf(PEM_BEGIN_PREFIX, pos);
    if (beginIdx === -1) {
      result += text.slice(pos);
      break;
    }
    const beginClose = text.indexOf(PEM_SUFFIX, beginIdx + PEM_BEGIN_PREFIX.length);
    if (beginClose === -1) {
      result += text.slice(pos);
      break;
    }
    const label = text.slice(beginIdx + PEM_BEGIN_PREFIX.length, beginClose);
    if (!/^[A-Z0-9 ]*PRIVATE KEY$/.test(label)) {
      result += text.slice(pos, beginClose + PEM_SUFFIX.length);
      pos = beginClose + PEM_SUFFIX.length;
      continue;
    }
    result += text.slice(pos, beginIdx) + "[REDACTED_PRIVATE_KEY]";
    const endMarker = `${PEM_END_PREFIX}${label}${PEM_SUFFIX}`;
    const endIdx = text.indexOf(endMarker, beginClose + PEM_SUFFIX.length);
    if (endIdx === -1) {
      // Unclosed private key block: redact through the end of the string.
      break;
    }
    pos = endIdx + endMarker.length;
  }
  return result;
}

function isValidStartTime(value) {
  return (
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.trim().length > 0)
  );
}

function isValidWindowId(value) {
  return (
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.trim().length > 0)
  );
}

/**
 * Creates an immutable binding pinning private capture to a specific process
 * instance and window handle so reused PIDs or window swaps are detected.
 */
export function createPrivateBinding({ pid, startTime, windowId, appName } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("createPrivateBinding: valid positive integer pid is required");
  }
  if (!isValidStartTime(startTime)) {
    throw new Error("createPrivateBinding: startTime is required");
  }
  if (!isValidWindowId(windowId)) {
    throw new Error("createPrivateBinding: windowId is required");
  }
  if (typeof appName !== "string" || appName.trim().length === 0) {
    throw new Error("createPrivateBinding: appName is required");
  }
  return Object.freeze({ pid, startTime, windowId, appName });
}

/**
 * Verifies a captured frame's source metadata against a private binding.
 * Fails closed when metadata is missing or any identity field differs.
 *
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifyFrameSource(binding, frameMeta) {
  if (!binding || typeof binding !== "object") {
    return { ok: false, reason: "missing-binding" };
  }
  if (!frameMeta || typeof frameMeta !== "object") {
    return { ok: false, reason: "missing-frame-meta" };
  }
  if (frameMeta.pid !== binding.pid) {
    return { ok: false, reason: "pid-mismatch" };
  }
  if (frameMeta.startTime !== binding.startTime) {
    return { ok: false, reason: "start-time-mismatch" };
  }
  if (frameMeta.windowId !== binding.windowId) {
    return { ok: false, reason: "window-id-mismatch" };
  }
  if (
    frameMeta.appName !== undefined &&
    String(frameMeta.appName).toLowerCase() !== String(binding.appName).toLowerCase()
  ) {
    return { ok: false, reason: "app-name-mismatch" };
  }
  return { ok: true };
}

function isPasswordNode(node) {
  return (
    node.isPassword === true ||
    (typeof node.role === "string" && node.role.toLowerCase() === "password")
  );
}

function filterNode(node) {
  if (!node || typeof node !== "object") {
    return node;
  }
  if (isPasswordNode(node)) {
    return null;
  }
  const clone = { ...node };
  if (Array.isArray(node.children)) {
    const filteredChildren = [];
    for (const child of node.children) {
      const next = filterNode(child);
      if (next !== null) {
        filteredChildren.push(next);
      }
    }
    clone.children = filteredChildren;
  }
  return clone;
}

/**
 * Recursively strips any UIA node marked as a password field (`isPassword === true`
 * or `role === "password"`) together with every descendant under it.
 * Never mutates the input tree.
 */
export function filterUiaTree(nodes) {
  if (Array.isArray(nodes)) {
    const result = [];
    for (const node of nodes) {
      const next = filterNode(node);
      if (next !== null) {
        result.push(next);
      }
    }
    return result;
  }
  if (nodes && typeof nodes === "object") {
    return filterNode(nodes);
  }
  return [];
}

/**
 * Best-effort redaction of common credential, token, PEM key, and payment-card
 * patterns from strings.
 *
 * NOTE: This is strictly best-effort hygiene for logs and outbound text, NOT a
 * complete privacy or DLP guarantee. Do not rely on it alone to make raw secret
 * content safe for untrusted or cloud transmission.
 */
export function redactSensitive(text) {
  if (typeof text !== "string" || text.length === 0) {
    return text;
  }
  return redactPemBlocks(text)
    .replace(BEARER_RE, "Bearer [REDACTED_TOKEN]")
    .replace(OPENAI_KEY_RE, "[REDACTED_KEY]")
    .replace(GOOGLE_KEY_RE, "[REDACTED_KEY]")
    .replace(GITHUB_KEY_RE, "[REDACTED_KEY]")
    .replace(SLACK_KEY_RE, "[REDACTED_KEY]")
    .replace(KV_SECRET_RE, "$1$2$1$3[REDACTED]")
    .replace(CARD_LIKE_RE, match => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 ? "[REDACTED_CARD]" : match;
    });
}

/**
 * Enforces that frames and audio are not persisted unless the caller records
 * explicit retention consent.
 */
export function assertNoRetention(config = {}) {
  const persists = config?.persistFrames === true || config?.persistAudio === true;
  if (persists && config?.explicitRetentionConsent !== true) {
    throw new Error("Silent persistence of frames or audio is forbidden without explicitRetentionConsent");
  }
  return true;
}

/**
 * Checks per-channel consent strictly in isolation.
 * Enabling one channel (e.g. `localScreen`) never authorizes another (e.g. `cloudScreen`).
 *
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkCloudConsent({ dataChannel, consents } = {}) {
  if (typeof dataChannel !== "string" || !DATA_CHANNEL_SET.has(dataChannel)) {
    return { ok: false, reason: "unknown-data-channel" };
  }
  if (!consents || typeof consents !== "object") {
    return { ok: false, reason: "missing-consents" };
  }
  if (!Object.hasOwn(consents, dataChannel) || consents[dataChannel] !== true) {
    return { ok: false, reason: `consent-denied:${dataChannel}` };
  }
  return { ok: true };
}
