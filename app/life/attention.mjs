const TYPE_BASE_SALIENCE = Object.freeze({
  user_message: 0.95,
  direct_mention: 0.95,
  goal_due: 0.82,
  reminder: 0.8,
  error: 0.8,
  alert: 0.72,
  notification: 0.55,
  file_change: 0.52,
  app_switch: 0.5,
  idle_tick: 0.25,
});

const PRIORITY_SALIENCE = Object.freeze({
  high: 0.85,
  medium: 0.55,
  low: 0.3,
});

function clamp01(value, fallback = 0) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function baseSalienceFor(event) {
  if (typeof event?.salience === "number" && Number.isFinite(event.salience)) {
    return clamp01(event.salience, 0.45);
  }
  const priority = typeof event?.priority === "string" ? event.priority.toLowerCase() : "";
  if (Object.hasOwn(PRIORITY_SALIENCE, priority)) {
    return PRIORITY_SALIENCE[priority];
  }
  const type = typeof event?.type === "string" ? event.type : "";
  if (Object.hasOwn(TYPE_BASE_SALIENCE, type)) {
    return TYPE_BASE_SALIENCE[type];
  }
  return 0.45;
}

export function createAttentionTracker({ habituationWindowMs = 60_000, maxHistory = 30 } = {}) {
  const windowMs =
    typeof habituationWindowMs === "number" && Number.isFinite(habituationWindowMs) && habituationWindowMs >= 0
      ? habituationWindowMs
      : 60_000;
  const limit =
    typeof maxHistory === "number" && Number.isFinite(maxHistory) && maxHistory >= 1
      ? Math.floor(maxHistory)
      : 30;

  let history = [];

  function prune(now) {
    history = history.filter((entry) => now - entry.timestamp <= windowMs);
    if (history.length > limit) {
      history = history.slice(history.length - limit);
    }
  }

  function scoreEvent(
    event,
    { focusedApp = null, userTyping = false, personality = null, now = Date.now() } = {},
  ) {
    const safeNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    prune(safeNow);

    const type = typeof event?.type === "string" ? event.type : "unknown";
    const source = typeof event?.source === "string" ? event.source : "unknown";
    const key = `${type}::${source}`;

    let priorCount = 0;
    for (const entry of history) {
      const age = safeNow - entry.timestamp;
      if (entry.key === key && age >= 0 && age <= windowMs) {
        priorCount += 1;
      }
    }

    let salience = baseSalienceFor(event);

    const curiosityTrait = clamp01(personality?.curiosity, 0.5);
    const matchesFocusedApp =
      typeof focusedApp === "string" &&
      focusedApp.length > 0 &&
      source.length > 0 &&
      (source.toLowerCase() === focusedApp.toLowerCase() ||
        source.toLowerCase().includes(focusedApp.toLowerCase()) ||
        focusedApp.toLowerCase().includes(source.toLowerCase()));

    if (matchesFocusedApp) {
      salience += 0.08;
    }

    if (priorCount === 0 && curiosityTrait > 0.5) {
      salience += (curiosityTrait - 0.5) * 0.1;
    }

    const habituated = priorCount > 0;
    if (habituated) {
      salience *= Math.pow(0.5, priorCount);
    }

    if (userTyping === true) {
      salience *= 0.25;
    }

    salience = clamp01(salience, 0);

    history.push({ key, timestamp: safeNow });
    prune(safeNow);

    let reason = "ambient";
    if (userTyping === true) {
      reason = "user-typing-suppressed";
    } else if (habituated) {
      reason = "habituated";
    } else if (salience >= 0.7) {
      reason = "novel-high-salience";
    } else if (matchesFocusedApp) {
      reason = "focused-app-relevant";
    }

    return { salience, habituated, reason };
  }

  return { scoreEvent };
}
