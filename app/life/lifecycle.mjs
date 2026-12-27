export const LIFE_STATES = Object.freeze([
  "sleeping",
  "waking",
  "resting",
  "idle",
  "exploring",
  "observing",
  "working",
  "speaking",
  "waiting",
]);

const VALID_LIFE_STATE_SET = new Set(LIFE_STATES);
const VALID_SLEEP_REASONS = new Set(["locked", "inactivity", "circadian"]);
const DEFAULT_DRIVES = Object.freeze({
  curiosity: 0.5,
  energy: 0.75,
  focus: 0.5,
  socialDrive: 0.45,
});

const WAKE_DURATION_MS = 4_000;
const DEFAULT_IDLE_REST_MS = 180_000;

function clamp01(value, fallback = 0.5) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function normalizeHour(hour) {
  if (typeof hour !== "number" || !Number.isFinite(hour)) return 12;
  return ((hour % 24) + 24) % 24;
}

function isWithinSleepWindow(localHour, sleepHour, wakeHour) {
  const h = normalizeHour(localHour);
  const start = normalizeHour(sleepHour);
  const end = normalizeHour(wakeHour);
  if (start === end) return false;
  if (start < end) return h >= start && h < end;
  return h >= start || h < end;
}

function isNearSleepHour(localHour, sleepHour, wakeHour) {
  if (isWithinSleepWindow(localHour, sleepHour, wakeHour)) return true;
  const h = normalizeHour(localHour);
  const start = normalizeHour(sleepHour);
  const distBeforeSleep = ((start - h) + 24) % 24;
  return distBeforeSleep <= 1.5;
}

function sanitizeTimestamp(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function sanitizeOptionalTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export function createDriveVector(overrides = {}) {
  const src = overrides && typeof overrides === "object" ? overrides : {};
  return {
    curiosity: clamp01(src.curiosity, DEFAULT_DRIVES.curiosity),
    energy: clamp01(src.energy, DEFAULT_DRIVES.energy),
    focus: clamp01(src.focus, DEFAULT_DRIVES.focus),
    socialDrive: clamp01(src.socialDrive, DEFAULT_DRIVES.socialDrive),
  };
}

function normalizeLifeState(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const state = VALID_LIFE_STATE_SET.has(src.state) ? src.state : "idle";
  const sleepReason = VALID_SLEEP_REASONS.has(src.sleepReason) ? src.sleepReason : null;
  return {
    state,
    drives: createDriveVector(src.drives),
    sinceMs: sanitizeTimestamp(src.sinceMs, 0),
    lastTickMs: sanitizeTimestamp(src.lastTickMs, 0),
    restingSinceMs: sanitizeOptionalTimestamp(src.restingSinceMs),
    sleepingSinceMs: sanitizeOptionalTimestamp(src.sleepingSinceMs),
    wakingSinceMs: sanitizeOptionalTimestamp(src.wakingSinceMs),
    idleMs: sanitizeTimestamp(src.idleMs, 0),
    sleepReason,
  };
}

export function stepLifecycle(
  state,
  {
    now = 0,
    dtMs = 0,
    idleMs,
    activeGoalCount = 0,
    localHour = 12,
    sleepingLocked = false,
    personality = null,
    userActive = false,
    spatialContext = null,
  } = {},
) {
  const prev = normalizeLifeState(state);
  const safeNow = sanitizeTimestamp(now, prev.lastTickMs);
  const safeDtMs = typeof dtMs === "number" && Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
  const dtMin = Math.min(safeDtMs / 60_000, 180);

  const idleRestMs =
    typeof personality?.idleRestMs === "number" && Number.isFinite(personality.idleRestMs) && personality.idleRestMs > 0
      ? personality.idleRestMs
      : DEFAULT_IDLE_REST_MS;
  const idleSleepMs = idleRestMs * 2;
  const sleepHour = personality?.sleepHour ?? 23;
  const wakeHour = personality?.wakeHour ?? 7;
  const curiosityTrait = clamp01(personality?.curiosity, 0.5);
  const chattinessTrait = clamp01(personality?.chattiness, 0.5);
  const energyBias = clamp01(personality?.energyBias, 0.5);

  const effectiveIdleMs =
    typeof idleMs === "number" && Number.isFinite(idleMs) && idleMs >= 0
      ? idleMs
      : userActive
        ? 0
        : prev.idleMs + safeDtMs;

  const inSleepWindow = isWithinSleepWindow(localHour, sleepHour, wakeHour);
  const nearSleep = isNearSleepHour(localHour, sleepHour, wakeHour);
  const normalizedHour = normalizeHour(localHour);
  const isWakeHour = Math.floor(normalizedHour) === Math.floor(normalizeHour(wakeHour));
  const fullScreen = spatialContext?.fullScreen === true;

  let nextState = prev.state;
  let nextSleepReason = prev.sleepReason;
  let nextRestingSinceMs = prev.restingSinceMs;
  let nextSleepingSinceMs = prev.sleepingSinceMs;
  let nextWakingSinceMs = prev.wakingSinceMs;

  if (sleepingLocked === true) {
    nextState = "sleeping";
    nextSleepReason = "locked";
    if (prev.state !== "sleeping") nextSleepingSinceMs = safeNow;
  } else if (prev.state === "sleeping") {
    const unlockedMidday = prev.sleepReason === "locked" && (!inSleepWindow || effectiveIdleMs < idleRestMs);
    const circadianWake = prev.sleepReason === "circadian" && !inSleepWindow;
    const activityWake = userActive === true || effectiveIdleMs < idleRestMs;
    const wakeHourReached = isWakeHour && !inSleepWindow;

    if (activityWake || wakeHourReached || circadianWake || unlockedMidday) {
      nextState = "waking";
      nextSleepReason = null;
      nextWakingSinceMs = safeNow;
      nextSleepingSinceMs = null;
    }
  } else if (prev.state === "waking") {
    const wakeStart = prev.wakingSinceMs ?? prev.sinceMs;
    if (safeNow - wakeStart >= WAKE_DURATION_MS) {
      nextState = activeGoalCount > 0 ? "working" : "idle";
      nextWakingSinceMs = null;
    }
  } else if (prev.state === "resting") {
    if (activeGoalCount > 0) {
      nextState = "working";
      nextRestingSinceMs = null;
    } else if (userActive === true && effectiveIdleMs < idleRestMs) {
      nextState = "idle";
      nextRestingSinceMs = null;
    } else if (effectiveIdleMs >= idleSleepMs || (inSleepWindow && prev.drives.energy <= 0.35)) {
      nextState = "sleeping";
      nextSleepReason = inSleepWindow ? "circadian" : "inactivity";
      nextSleepingSinceMs = safeNow;
      nextRestingSinceMs = null;
    }
  } else if (prev.state !== "speaking" && prev.state !== "waiting") {
    if (activeGoalCount > 0) {
      nextState = "working";
    } else if (effectiveIdleMs >= idleRestMs) {
      nextState = "resting";
      nextRestingSinceMs = safeNow;
    } else if (inSleepWindow && prev.drives.energy <= 0.3 && effectiveIdleMs >= idleRestMs * 0.5) {
      nextState = "resting";
      nextRestingSinceMs = safeNow;
    }
  }

  let { curiosity, energy, focus, socialDrive } = prev.drives;

  if (dtMin > 0) {
    if (nextState === "sleeping") {
      energy += 0.08 * dtMin;
      focus += 0.02 * dtMin;
      curiosity += 0.01 * dtMin;
      socialDrive += 0.005 * dtMin;
    } else if (nextState === "resting") {
      energy += 0.04 * dtMin;
      focus -= 0.01 * dtMin;
      curiosity += 0.012 * dtMin * (0.5 + curiosityTrait);
      socialDrive += 0.005 * dtMin;
    } else {
      const drainScale = 1.25 - 0.5 * energyBias;
      const circadianDip = nearSleep ? 0.03 : 0;
      energy -= (0.015 * drainScale + circadianDip) * dtMin;

      if (nextState === "working") {
        focus += 0.04 * dtMin;
        curiosity -= 0.01 * dtMin;
        socialDrive -= 0.005 * dtMin;
      } else if (nextState === "exploring") {
        curiosity -= 0.03 * dtMin;
        focus -= 0.01 * dtMin;
        socialDrive += 0.01 * dtMin * (0.5 + chattinessTrait);
      } else if (nextState === "speaking") {
        socialDrive -= 0.04 * dtMin;
        focus += 0.01 * dtMin;
      } else {
        const curiosityGain = fullScreen ? 0.005 : 0.02;
        curiosity += curiosityGain * dtMin * (0.5 + curiosityTrait);
        focus -= 0.01 * dtMin;
        socialDrive += 0.015 * dtMin * (0.5 + chattinessTrait);
      }
    }
  }

  const stateChanged = nextState !== prev.state;

  return {
    state: nextState,
    drives: createDriveVector({ curiosity, energy, focus, socialDrive }),
    sinceMs: stateChanged ? safeNow : prev.sinceMs,
    lastTickMs: safeNow,
    restingSinceMs: nextRestingSinceMs,
    sleepingSinceMs: nextSleepingSinceMs,
    wakingSinceMs: nextWakingSinceMs,
    idleMs: effectiveIdleMs,
    sleepReason: nextSleepReason,
  };
}

export function serializeLifeState(state) {
  return JSON.stringify(normalizeLifeState(state));
}

export function deserializeLifeState(json) {
  if (typeof json === "string") {
    try {
      const parsed = JSON.parse(json);
      return normalizeLifeState(parsed);
    } catch {
      return normalizeLifeState(null);
    }
  }
  if (json && typeof json === "object") {
    return normalizeLifeState(json);
  }
  return normalizeLifeState(null);
}
