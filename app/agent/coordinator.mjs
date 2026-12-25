import { randomUUID } from "node:crypto";

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function createCoordinator({ clock = () => Date.now() } = {}) {
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function");
  }

  let lease = null;
  let brainQueueTail = Promise.resolve();

  function clearIfExpired() {
    if (lease && !lease.quarantined && clock() >= lease.expiresAt) {
      lease = null;
    }
  }

  function acquireInputLock(instanceId, { ttlMs = 30_000 } = {}) {
    if (!isNonEmptyString(instanceId)) {
      throw new TypeError("instanceId must be a non-empty string");
    }
    if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError("ttlMs must be a positive finite number");
    }

    clearIfExpired();
    if (lease !== null) {
      return lease.quarantined
        ? { ok: false, owner: lease.instanceId, reason: "lease-held", quarantined: true }
        : { ok: false, owner: lease.instanceId, reason: "lease-held" };
    }

    const leaseId = randomUUID();
    const expiresAt = clock() + ttlMs;
    lease = {
      instanceId,
      leaseId,
      expiresAt,
      quarantined: false,
    };
    return { ok: true, leaseId, expiresAt };
  }

  function renewInputLock(instanceId, leaseId, ttlMs = 30_000) {
    if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError("ttlMs must be a positive finite number");
    }

    clearIfExpired();
    if (
      !lease ||
      lease.quarantined ||
      lease.instanceId !== instanceId ||
      lease.leaseId !== leaseId
    ) {
      return { ok: false };
    }

    lease.expiresAt = clock() + ttlMs;
    return { ok: true, expiresAt: lease.expiresAt };
  }

  function releaseInputLock(instanceId, leaseId, { confirmedStopped = true } = {}) {
    clearIfExpired();
    if (!lease || lease.instanceId !== instanceId || lease.leaseId !== leaseId) {
      return { ok: false };
    }
    if (!confirmedStopped) {
      lease.quarantined = true;
      return { ok: false, quarantined: true };
    }

    lease = null;
    return { ok: true };
  }

  function activeOwner() {
    clearIfExpired();
    if (!lease) {
      return null;
    }
    return {
      instanceId: lease.instanceId,
      leaseId: lease.leaseId,
      expiresAt: lease.expiresAt,
    };
  }

  function clearQuarantine(instanceId) {
    if (!lease || !lease.quarantined || lease.instanceId !== instanceId) {
      return { ok: false };
    }
    lease = null;
    return { ok: true };
  }

  function runSharedBrain(instanceId, fn) {
    if (!isNonEmptyString(instanceId)) {
      return Promise.reject(new TypeError("instanceId must be a non-empty string"));
    }
    if (typeof fn !== "function") {
      return Promise.reject(new TypeError("fn must be a function"));
    }

    const result = brainQueueTail.then(() => fn());
    brainQueueTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    acquireInputLock,
    renewInputLock,
    releaseInputLock,
    activeOwner,
    clearQuarantine,
    runSharedBrain,
  };
}
