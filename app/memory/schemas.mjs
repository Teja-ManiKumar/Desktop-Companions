import { redactSensitive } from "../safety/privacy.mjs";

export const MEMORY_TYPES = Object.freeze([
  "working",
  "episodic",
  "semantic",
  "procedural",
  "preference",
  "prospective",
  "identity",
  "environmental",
]);

export const UNTRUSTED_SOURCES = Object.freeze([
  "webpage",
  "screen",
  "document",
  "email",
  "clipboard",
  "external_tool",
]);

const MEMORY_TYPE_SET = new Set(MEMORY_TYPES);
const UNTRUSTED_SOURCE_SET = new Set(UNTRUSTED_SOURCES);

const FORBIDDEN_ROUTINE_KEYS = new Set([
  "x",
  "y",
  "width",
  "height",
  "elementindex",
  "index",
  "xpath",
  "selector",
  "text",
  "value",
  "password",
  "token",
  "secret",
]);

const MAX_UNTRUSTED_CONFIDENCE = 0.4;
const DEFAULT_TRUSTED_CONFIDENCE = 0.8;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function redactStringsDeep(value, active = new Set()) {
  if (typeof value === "string") {
    return redactSensitive(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return `[Binary:${value.byteLength}B]`;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (active.has(value)) {
    return "[Circular]";
  }
  active.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactStringsDeep(item, active));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactStringsDeep(v, active);
    }
    return out;
  } finally {
    active.delete(value);
  }
}

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Invalid ${fieldName}: non-empty string required`);
  }
  return value.trim();
}

function validateRoutineStep(step, idx) {
  if (!isPlainObject(step)) {
    throw new TypeError(`Invalid routine step[${idx}]: plain object required`);
  }

  const keys = Object.keys(step);
  if (keys.length === 0) {
    throw new TypeError(`Invalid routine step[${idx}]: empty step`);
  }

  for (const key of keys) {
    if (FORBIDDEN_ROUTINE_KEYS.has(key.toLowerCase())) {
      throw new Error(`Forbidden routine step field "${key}" at step[${idx}]`);
    }
  }

  if (keys.length === 1 && keys[0] === "searchWordIndex") {
    const wordIdx = step.searchWordIndex;
    if (!Number.isInteger(wordIdx) || wordIdx < 1) {
      throw new Error(
        `Invalid routine step[${idx}]: searchWordIndex must be a 1-based positive integer`,
      );
    }
    return { searchWordIndex: wordIdx };
  }

  if (keys.length === 1 && keys[0] === "handoffToPlanner") {
    if (step.handoffToPlanner !== true) {
      throw new Error(
        `Invalid routine step[${idx}]: handoffToPlanner must be true`,
      );
    }
    return { handoffToPlanner: true };
  }

  if (
    keys.length === 3 &&
    Object.hasOwn(step, "role") &&
    Object.hasOwn(step, "label") &&
    Object.hasOwn(step, "action")
  ) {
    return {
      role: requireNonEmptyString(step.role, `step[${idx}].role`),
      label: requireNonEmptyString(step.label, `step[${idx}].label`),
      action: requireNonEmptyString(step.action, `step[${idx}].action`),
    };
  }

  throw new Error(
    `Invalid routine step[${idx}]: must be { role, label, action }, { searchWordIndex }, or { handoffToPlanner: true }`,
  );
}

/**
 * Validates that a procedural routine contains only coordinate-free,
 * secret-free declarative steps.
 */
export function validateRoutine({ name, appName, steps } = {}) {
  const cleanName = requireNonEmptyString(name, "name");
  const cleanAppName = requireNonEmptyString(appName, "appName");

  if (!Array.isArray(steps) || steps.length === 0) {
    throw new TypeError("Invalid steps: non-empty array required");
  }

  const cleanSteps = steps.map((step, idx) => validateRoutineStep(step, idx));

  return {
    name: cleanName,
    appName: cleanAppName,
    steps: cleanSteps,
  };
}

/**
 * Returns true if the provenance source is in UNTRUSTED_SOURCES.
 */
export function isUntrustedSource(source) {
  if (typeof source !== "string") {
    return false;
  }
  return UNTRUSTED_SOURCE_SET.has(source.trim().toLowerCase());
}

/**
 * Validates, redacts, and applies the memory poisoning guard to a memory input
 * before persistence.
 */
export function sanitizeMemoryInput({
  companionInstanceId,
  type,
  key,
  content,
  provenance,
  tags,
  pinned,
  expiresAt,
  confidence,
  trustedDirective,
} = {}) {
  const ownerId = requireNonEmptyString(
    companionInstanceId,
    "companionInstanceId",
  );

  if (typeof type !== "string" || !MEMORY_TYPE_SET.has(type)) {
    throw new TypeError(`Invalid memory type: ${String(type)}`);
  }

  const cleanKey = requireNonEmptyString(key, "key");

  if (typeof content !== "string") {
    throw new TypeError(
      "Invalid content: string required (binary/non-string payloads are rejected)",
    );
  }

  let cleanProvenance;
  if (provenance === undefined || provenance === null) {
    cleanProvenance = { source: "unknown" };
  } else if (!isPlainObject(provenance)) {
    throw new TypeError("Invalid provenance: plain object required");
  } else {
    const source =
      provenance.source === undefined
        ? "unknown"
        : requireNonEmptyString(provenance.source, "provenance.source");
    cleanProvenance = {
      ...redactStringsDeep(provenance),
      source,
    };
  }

  let cleanTags = [];
  if (tags !== undefined && tags !== null) {
    if (!Array.isArray(tags)) {
      throw new TypeError("Invalid tags: array of strings required");
    }
    const seen = new Set();
    for (const tag of tags) {
      if (typeof tag !== "string") {
        throw new TypeError("Invalid tags: all entries must be strings");
      }
      const trimmed = redactSensitive(tag.trim());
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        cleanTags.push(trimmed);
      }
    }
  }

  let cleanExpiresAt = null;
  if (expiresAt !== undefined && expiresAt !== null) {
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
      throw new TypeError("Invalid expiresAt: finite epoch ms number or null required");
    }
    cleanExpiresAt = expiresAt;
  }

  let baseConfidence = DEFAULT_TRUSTED_CONFIDENCE;
  if (confidence !== undefined && confidence !== null) {
    if (typeof confidence !== "number" || !Number.isFinite(confidence)) {
      throw new TypeError("Invalid confidence: finite number required");
    }
    baseConfidence = Math.min(1, Math.max(0, confidence));
  }

  const untrusted = isUntrustedSource(cleanProvenance.source);
  const finalConfidence = untrusted
    ? Math.min(baseConfidence, MAX_UNTRUSTED_CONFIDENCE)
    : baseConfidence;
  const finalPinned = untrusted ? false : pinned === true;
  const finalTrustedDirective = untrusted ? false : trustedDirective === true;

  return {
    companionInstanceId: ownerId,
    type,
    key: cleanKey,
    content: redactSensitive(content),
    provenance: cleanProvenance,
    tags: cleanTags,
    confidence: finalConfidence,
    pinned: finalPinned,
    trustedDirective: finalTrustedDirective,
    expiresAt: cleanExpiresAt,
  };
}
