import { redactSensitive } from "./privacy.mjs";

const SENSITIVE_KEY_NAMES = new Set([
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "cookie",
  "credential",
]);

function isSensitiveKey(key) {
  if (typeof key !== "string") {
    return false;
  }
  return SENSITIVE_KEY_NAMES.has(key.trim().toLowerCase().replace(/_/g, ""));
}

function redactValue(value, activePath) {
  if (typeof value === "string") {
    return redactSensitive(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (activePath.has(value)) {
    return "[Circular]";
  }
  activePath.add(value);
  try {
    if (value instanceof Error) {
      const out = {
        name: redactSensitive(String(value.name ?? "Error")),
        message: redactSensitive(String(value.message ?? "")),
      };
      if (typeof value.stack === "string") {
        out.stack = redactSensitive(value.stack);
      }
      return out;
    }
    if (value instanceof URL) {
      return redactSensitive(value.toString());
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (value instanceof Map) {
      const entries = [];
      for (const [k, v] of value.entries()) {
        entries.push([
          redactValue(k, activePath),
          isSensitiveKey(k) ? "[REDACTED]" : redactValue(v, activePath),
        ]);
      }
      return entries;
    }
    if (value instanceof Set) {
      const items = [];
      for (const item of value.values()) {
        items.push(redactValue(item, activePath));
      }
      return items;
    }
    if (Array.isArray(value)) {
      return value.map(item => redactValue(item, activePath));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return "[Object]";
    }
    const copy = {};
    for (const [key, val] of Object.entries(value)) {
      copy[key] = isSensitiveKey(key) ? "[REDACTED]" : redactValue(val, activePath);
    }
    return copy;
  } finally {
    activePath.delete(value);
  }
}

/**
 * Bounded in-memory audit ring buffer that runs all string fields through
 * best-effort `redactSensitive()` before storage and redacts sensitive keys.
 */
export function createAuditLog({ maxEntries = 500 } = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 0;
  const buffer = [];

  function record(entry) {
    const redacted = redactValue(entry, new Set());
    const stored =
      redacted && typeof redacted === "object" ? Object.freeze(redacted) : redacted;
    if (limit > 0) {
      buffer.push(stored);
      if (buffer.length > limit) {
        buffer.splice(0, buffer.length - limit);
      }
    }
    return stored;
  }

  function entries(count) {
    if (count === undefined) {
      return buffer.slice();
    }
    if (!Number.isFinite(count) || count <= 0) {
      return [];
    }
    return buffer.slice(-Math.floor(count));
  }

  function clear() {
    buffer.length = 0;
  }

  return Object.freeze({ record, entries, clear });
}
