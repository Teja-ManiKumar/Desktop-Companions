import { redactSensitive } from "./privacy.mjs";

function redactValue(value, seen) {
  if (typeof value === "string") {
    return redactSensitive(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map(item => redactValue(item, seen));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const copy = {};
  for (const [key, val] of Object.entries(value)) {
    copy[key] = redactValue(val, seen);
  }
  return copy;
}

/**
 * Bounded in-memory audit ring buffer that runs all string fields through
 * best-effort `redactSensitive()` before storage.
 */
export function createAuditLog({ maxEntries = 500 } = {}) {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 0;
  const buffer = [];

  function record(entry) {
    const redacted = redactValue(entry, new WeakSet());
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
