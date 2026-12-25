import { randomUUID } from "node:crypto";

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Creates a fail-closed coordinator paired with a separate trusted supervisor
 * capability. Companions receive only `coordinator`, which cannot self-confirm
 * execution stop or clear a quarantined input lease.
 */
export function createCoordinatorPair({ clock = () => Date.now(), supervisorToken } = {}) {
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function");
  }
  const secretToken = typeof supervisorToken === "symbol" ? supervisorToken : Symbol("coordinator.supervisor");

  let lease = null;
  let brainQueueTail = Promise.resolve();

  function isTrusted(token) {
    return typeof token === "symbol" && token === secretToken;
  }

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

  function releaseInputLock(instanceId, leaseId, options = {}) {
    clearIfExpired();
    if (!lease || lease.instanceId !== instanceId || lease.leaseId !== leaseId) {
      return { ok: false };
    }
    const { confirmedStopped = false, supervisorToken: callerToken } = options ?? {};
    if (confirmedStopped !== true) {
      lease.quarantined = true;
      return { ok: false, quarantined: true, reason: "stop-unconfirmed" };
    }
    if (!isTrusted(callerToken)) {
      lease.quarantined = true;
      return { ok: false, quarantined: true, reason: "untrusted-stop-confirmation" };
    }

    lease = null;
    return { ok: true };
  }

  function activeOwner() {
    clearIfExpired();
    if (!lease) {
      return null;
    }
    // Security #6: omit leaseId from untrusted coordinator view so peers cannot force-quarantine or renew.
    return {
      instanceId: lease.instanceId,
      expiresAt: lease.expiresAt,
      ...(lease.quarantined ? { quarantined: true } : {}),
    };
  }

  function supervisorActiveOwner() {
    clearIfExpired();
    if (!lease) {
      return null;
    }
    return {
      instanceId: lease.instanceId,
      leaseId: lease.leaseId,
      expiresAt: lease.expiresAt,
      ...(lease.quarantined ? { quarantined: true } : {}),
    };
  }

  function clearQuarantine(instanceId, options = {}) {
    const callerToken = typeof options === "symbol" ? options : options?.supervisorToken;
    if (!isTrusted(callerToken)) {
      return { ok: false, reason: "untrusted-supervisor" };
    }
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

  const coordinator = {
    acquireInputLock,
    renewInputLock,
    releaseInputLock,
    activeOwner,
    clearQuarantine,
    runSharedBrain,
  };

  const supervisor = {
    confirmStopped(instanceId, leaseId) {
      return releaseInputLock(instanceId, leaseId, {
        confirmedStopped: true,
        supervisorToken: secretToken,
      });
    },
    clearQuarantine(instanceId) {
      return clearQuarantine(instanceId, { supervisorToken: secretToken });
    },
    activeOwner: supervisorActiveOwner,
  };

  return { coordinator, supervisor };
}

/**
 * Convenience wrapper returning only the fail-closed coordinator face.
 * Unless the caller explicitly supplies a Symbol `supervisorToken`, no caller
 * holding only this object can confirm stop or clear quarantine.
 */
export function createCoordinator(options = {}) {
  return createCoordinatorPair(options).coordinator;
}
