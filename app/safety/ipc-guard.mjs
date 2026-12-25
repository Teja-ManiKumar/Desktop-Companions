function extractOrigin(frameUrl) {
  if (typeof frameUrl !== "string" || frameUrl.trim().length === 0) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(frameUrl);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (parsed.protocol === "file:") {
    if (parsed.host || parsed.hostname) {
      return null;
    }
    return "file://";
  }
  if (parsed.origin && parsed.origin !== "null") {
    return parsed.origin;
  }
  // Custom schemes such as spider://companion report origin === "null" in Node's URL.
  if (parsed.host) {
    return `${parsed.protocol}//${parsed.host}`;
  }
  return null;
}

/**
 * Creates a strict IPC message guard validating sender ID, channel allowlist,
 * main-frame requirement, origin, and payload schema.
 */
export function createIpcGuard({ allowedSenders, allowedOrigins, channels } = {}) {
  const isSenderAllowed =
    typeof allowedSenders === "function"
      ? allowedSenders
      : allowedSenders instanceof Set
        ? id => typeof id === "number" && Number.isFinite(id) && allowedSenders.has(id)
        : () => false;

  const originSet = allowedOrigins instanceof Set ? allowedOrigins : new Set();
  const channelMap = channels && typeof channels === "object" ? channels : {};

  function assertMessage({ senderId, frameUrl, isMainFrame, channel, payload } = {}) {
    if (!isSenderAllowed(senderId)) {
      return { ok: false, reason: "unauthorized-sender" };
    }

    if (typeof channel !== "string" || !Object.hasOwn(channelMap, channel)) {
      return { ok: false, reason: "unknown-channel" };
    }

    const channelDef = channelMap[channel];
    if (!channelDef || typeof channelDef.validate !== "function") {
      return { ok: false, reason: "invalid-channel-definition" };
    }

    const requireMainFrame = channelDef.requireMainFrame !== false;
    if (requireMainFrame && isMainFrame !== true) {
      return { ok: false, reason: "subframe-blocked" };
    }

    const origin = extractOrigin(frameUrl);
    if (origin === null || !originSet.has(origin)) {
      return { ok: false, reason: "unauthorized-origin" };
    }

    let result;
    try {
      result = channelDef.validate(payload);
    } catch {
      return { ok: false, reason: "payload-validation-error" };
    }
    if (!result || result.ok !== true) {
      return { ok: false, reason: result?.error || "invalid-payload" };
    }

    return { ok: true };
  }

  return Object.freeze({ assertMessage });
}
