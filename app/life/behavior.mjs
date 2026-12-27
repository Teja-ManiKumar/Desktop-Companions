const PRIORITY_OVERRIDES = Object.freeze([
  ["emergencyStop", "emergency_stop"],
  ["userInteraction", "user_interaction"],
  ["confirmPending", "confirm_pending"],
  ["goalUpdate", "goal_update"],
]);

function clamp01(value, fallback = 0.5) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function createBehaviorEngine({ hysteresisMargin = 0.12, maxRecentBehaviors = 5 } = {}) {
  const margin =
    typeof hysteresisMargin === "number" && Number.isFinite(hysteresisMargin) && hysteresisMargin >= 0
      ? hysteresisMargin
      : 0.12;
  const historyLimit =
    typeof maxRecentBehaviors === "number" && Number.isFinite(maxRecentBehaviors) && maxRecentBehaviors >= 0
      ? Math.floor(maxRecentBehaviors)
      : 5;

  let currentBehavior = null;
  let recentBehaviors = [];

  function historyPenalty(id, history) {
    if (!Array.isArray(history) || history.length === 0) return 0;
    let count = 0;
    for (const entry of history) {
      if (entry === id) count += 1;
    }
    const lastPenalty = history[history.length - 1] === id ? 0.03 : 0;
    return Math.min(0.06, lastPenalty + count * 0.01);
  }

  function recordBehavior(id) {
    currentBehavior = id;
    if (historyLimit === 0) {
      recentBehaviors = [];
      return;
    }
    recentBehaviors.push(id);
    if (recentBehaviors.length > historyLimit) {
      recentBehaviors = recentBehaviors.slice(recentBehaviors.length - historyLimit);
    }
  }

  function scoreBehaviors({ drives = {}, context = {}, personality = {}, recentHistory } = {}) {
    const c = clamp01(drives?.curiosity, 0.5);
    const e = clamp01(drives?.energy, 0.7);
    const f = clamp01(drives?.focus, 0.5);
    const s = clamp01(drives?.socialDrive, 0.4);

    const pCur = clamp01(personality?.curiosity, 0.5);
    const pChat = clamp01(personality?.chattiness, 0.5);
    const pEnergy = clamp01(personality?.energyBias, 0.5);

    const isIdle =
      context?.lifeState === "idle" ||
      (typeof context?.idleMs === "number" && Number.isFinite(context.idleMs) && context.idleMs >= 10_000);
    const isRestingOrSleeping =
      context?.lifeState === "sleeping" || context?.lifeState === "resting";
    const activeGoalCount =
      typeof context?.activeGoalCount === "number" && Number.isFinite(context.activeGoalCount) && context.activeGoalCount > 0
        ? context.activeGoalCount
        : 0;
    const fullScreen =
      context?.spatialContext?.fullScreen === true ||
      context?.spatialContext?.avoidArea === true ||
      context?.spatialContext?.inFullscreenArea === true;
    const userTyping = context?.userTyping === true;
    const history = Array.isArray(recentHistory) ? recentHistory : recentBehaviors;

    let exploreScore = 0.45 * c + 0.25 * (1 - f) + 0.2 * e + 0.1 * pCur;
    if (isIdle && !fullScreen) exploreScore += 0.1;
    if (fullScreen) exploreScore -= 0.5;
    if (e < 0.25) exploreScore -= 0.35;

    let initiateScore = 0.5 * s + 0.25 * pChat + 0.15 * e + 0.1 * c;
    if (fullScreen || userTyping) initiateScore -= 0.5;
    if (isRestingOrSleeping) initiateScore -= 0.4;

    let observeScore = 0.3 + 0.25 * (1 - s) + 0.15 * (1 - e);
    if (fullScreen || userTyping) observeScore += 0.25;

    let restScore = 0.72 * (1 - e) + 0.18 * (1 - pEnergy) + 0.1;
    if (isRestingOrSleeping || context?.sleepingLocked === true) restScore += 0.2;
    if (e < 0.3) restScore += 0.1;

    let focusScore = 0.45 * f + 0.25 * e + 0.15 * (1 - s) + (activeGoalCount > 0 ? 0.35 : -0.15);
    if (e < 0.2) focusScore -= 0.3;

    const raw = [
      { id: "explore_desktop", score: exploreScore },
      { id: "initiate_conversation", score: initiateScore },
      { id: "observe_quietly", score: observeScore },
      { id: "rest_or_sleep", score: restScore },
      { id: "focus_work", score: focusScore },
    ];

    const adjusted = raw.map(({ id, score }) => {
      const skipPenalty =
        (id === "rest_or_sleep" && e < 0.25) ||
        (id === "focus_work" && activeGoalCount > 0);
      const penalized = skipPenalty ? score : score - historyPenalty(id, history);
      return { id, score: clamp01(penalized, 0) };
    });

    adjusted.sort((a, b) => b.score - a.score);
    return adjusted;
  }

  function selectBehavior({
    drives = {},
    context = {},
    personality = {},
    scores = null,
    currentBehavior: currentOverride,
    recentHistory,
  } = {}) {
    const ranked = Array.isArray(scores)
      ? [...scores]
          .filter((item) => item && typeof item.id === "string" && typeof item.score === "number" && Number.isFinite(item.score))
          .map((item) => ({ id: item.id, score: clamp01(item.score, 0) }))
          .sort((a, b) => b.score - a.score)
      : scoreBehaviors({ drives, context, personality, recentHistory });

    for (const [flag, behaviorId] of PRIORITY_OVERRIDES) {
      if (context?.[flag] === true) {
        recordBehavior(behaviorId);
        return {
          behavior: behaviorId,
          source: behaviorId,
          hysteresisHeld: false,
          scores: ranked,
        };
      }
    }

    const best = ranked[0] ?? { id: "observe_quietly", score: 0 };
    const activeCurrent =
      typeof currentOverride === "string" && currentOverride.length > 0
        ? currentOverride
        : currentBehavior;

    if (activeCurrent && best.id !== activeCurrent) {
      const currentEntry = ranked.find((item) => item.id === activeCurrent);
      if (currentEntry && best.score <= currentEntry.score + margin) {
        recordBehavior(activeCurrent);
        return {
          behavior: activeCurrent,
          source: "utility_selected",
          hysteresisHeld: true,
          scores: ranked,
        };
      }
    }

    recordBehavior(best.id);
    return {
      behavior: best.id,
      source: "utility_selected",
      hysteresisHeld: false,
      scores: ranked,
    };
  }

  function getRecentBehaviors() {
    return [...recentBehaviors];
  }

  return {
    scoreBehaviors,
    selectBehavior,
    getRecentBehaviors,
  };
}
