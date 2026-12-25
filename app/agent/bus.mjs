import { validateEvent } from "./contracts.mjs";

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

export function createBus({ maxCount = 200, maxBytes = 2 * 1024 * 1024 } = {}) {
  if (!Number.isInteger(maxCount) || maxCount <= 0) {
    throw new RangeError("maxCount must be a positive integer");
  }
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("maxBytes must be a positive integer");
  }

  const subscribers = new Map();
  const buffer = [];
  let totalBytes = 0;

  function on(type, fn, { recipient } = {}) {
    if (typeof type !== "string" || type.trim().length === 0) {
      throw new TypeError("Event type must be a non-empty string");
    }
    if (typeof fn !== "function") {
      throw new TypeError("Listener must be a function");
    }
    if (recipient !== undefined && (typeof recipient !== "string" || recipient.trim().length === 0)) {
      throw new TypeError("recipient must be a non-empty string");
    }

    let set = subscribers.get(type);
    if (!set) {
      set = new Set();
      subscribers.set(type, set);
    }
    const entry = { fn, recipient };
    set.add(entry);

    return () => {
      const current = subscribers.get(type);
      if (!current) {
        return;
      }
      current.delete(entry);
      if (current.size === 0) {
        subscribers.delete(type);
      }
    };
  }

  function off(type, fn) {
    const set = subscribers.get(type);
    if (!set) {
      return;
    }
    for (const entry of [...set]) {
      if (entry.fn === fn) {
        set.delete(entry);
      }
    }
    if (set.size === 0) {
      subscribers.delete(type);
    }
  }

  function emit(event) {
    const check = validateEvent(event);
    if (!check.ok) {
      throw new TypeError(`Invalid event: ${check.error}`);
    }

    let json;
    try {
      json = JSON.stringify(event);
    } catch (err) {
      throw new TypeError(`Unserializable event: ${err.message}`);
    }

    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > maxBytes) {
      throw new RangeError(`Event exceeds maxBytes (${bytes} > ${maxBytes})`);
    }

    const snapshot = deepFreeze(JSON.parse(json));
    buffer.push({ event: snapshot, bytes });
    totalBytes += bytes;

    while (buffer.length > maxCount || totalBytes > maxBytes) {
      const dropped = buffer.shift();
      totalBytes -= dropped.bytes;
    }

    const set = subscribers.get(snapshot.type);
    if (set) {
      for (const entry of [...set]) {
        if (
          entry.recipient === undefined ||
          snapshot.recipient === undefined ||
          entry.recipient === snapshot.recipient
        ) {
          try {
            entry.fn(snapshot);
          } catch {
            // Isolate throwing listener so sibling subscribers still receive the event.
          }
        }
      }
    }

    return snapshot;
  }

  function recent(limit = 50) {
    if (!Number.isFinite(limit)) {
      return [];
    }
    const count = Math.floor(limit);
    if (count <= 0) {
      return [];
    }
    return buffer.slice(-count).map(item => item.event);
  }

  function stats() {
    return { count: buffer.length, bytes: totalBytes };
  }

  function clear() {
    buffer.length = 0;
    totalBytes = 0;
  }

  return { on, off, emit, recent, stats, clear };
}
