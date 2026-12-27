import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { characters } from "../app/characters.mjs";
import { PERSONALITIES, getPersonality } from "../app/life/personality.mjs";
import {
  LIFE_STATES,
  createDriveVector,
  stepLifecycle,
  serializeLifeState,
  deserializeLifeState,
} from "../app/life/lifecycle.mjs";
import { createAttentionTracker } from "../app/life/attention.mjs";
import { shouldInitiate, isInQuietHours } from "../app/life/initiative.mjs";
import { createBehaviorEngine } from "../app/life/behavior.mjs";
import { resolveExpression } from "../app/life/expression.mjs";

const REQUIRED_PERSONALITY_IDS = [
  "eve",
  "wall-e",
  "dot",
  "muse",
  "grok",
  "bal-ganesh",
  "shinchan",
  "snowman",
];

const CLIP_SLOTS = ["greet", "curious", "celebrate", "rest", "sleep", "wake"];

describe("personality", () => {
  it("exports frozen PERSONALITIES covering all required characters", () => {
    assert.ok(Object.isFrozen(PERSONALITIES));
    for (const id of REQUIRED_PERSONALITY_IDS) {
      assert.ok(Object.hasOwn(PERSONALITIES, id), `missing personality for ${id}`);
      const p = PERSONALITIES[id];
      assert.equal(p.id, id);
      assert.equal(typeof p.displayName, "string");
      assert.ok(p.displayName.length > 0);
      assert.ok(p.curiosity >= 0 && p.curiosity <= 1);
      assert.ok(p.chattiness >= 0 && p.chattiness <= 1);
      assert.ok(p.energyBias >= 0 && p.energyBias <= 1);
      assert.ok(Number.isInteger(p.sleepHour) && p.sleepHour >= 0 && p.sleepHour <= 23);
      assert.ok(Number.isInteger(p.wakeHour) && p.wakeHour >= 0 && p.wakeHour <= 23);
      assert.ok(typeof p.idleRestMs === "number" && p.idleRestMs > 0);
      assert.equal(typeof p.voiceId, "string");
      assert.ok(p.voiceId.length > 0);
      for (const slot of CLIP_SLOTS) {
        assert.equal(typeof p.preferredClips[slot], "string");
      }
    }
  });

  it("validates every preferred clip against app/characters.mjs animations", () => {
    for (const id of REQUIRED_PERSONALITY_IDS) {
      const charAnims = characters.get(id)?.animations;
      assert.ok(charAnims, `character ${id} should exist in characters map`);
      const p = getPersonality(id);
      for (const slot of CLIP_SLOTS) {
        const clip = p.preferredClips[slot];
        assert.ok(
          Object.hasOwn(charAnims, clip),
          `personality ${id} slot ${slot} clip "${clip}" not in ${id}.animations`,
        );
      }
    }
  });

  it("gives distinct traits and unique voiceIds across personalities", () => {
    const eve = getPersonality("eve");
    const wallE = getPersonality("wall-e");
    const balGanesh = getPersonality("bal-ganesh");
    const shinchan = getPersonality("shinchan");

    const voiceIds = new Set(REQUIRED_PERSONALITY_IDS.map((id) => getPersonality(id).voiceId));
    assert.equal(voiceIds.size, REQUIRED_PERSONALITY_IDS.length);

    assert.notEqual(eve.chattiness, shinchan.chattiness);
    assert.notEqual(wallE.curiosity, balGanesh.curiosity);
    assert.notEqual(eve.energyBias, shinchan.energyBias);
    assert.notEqual(wallE.preferredClips.curious, balGanesh.preferredClips.curious);
    assert.notEqual(eve.preferredClips.celebrate, shinchan.preferredClips.celebrate);
  });

  it("returns neutral default profile with idle clips for unknown or prototype character IDs", () => {
    for (const unknownId of ["nonexistent-char", "__proto__", "constructor", "", null]) {
      const p = getPersonality(unknownId);
      assert.equal(p.curiosity, 0.5);
      assert.equal(p.chattiness, 0.5);
      assert.equal(p.energyBias, 0.5);
      for (const slot of CLIP_SLOTS) {
        assert.equal(p.preferredClips[slot], "idle");
      }
    }
  });
});

describe("lifecycle", () => {
  it("exports frozen LIFE_STATES with all expected states", () => {
    assert.ok(Object.isFrozen(LIFE_STATES));
    assert.deepEqual(LIFE_STATES, [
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
  });

  it("clamps drive vectors strictly to [0, 1] and handles non-finite inputs", () => {
    const d = createDriveVector({
      curiosity: 2.5,
      energy: -0.4,
      focus: Number.NaN,
      socialDrive: Number.POSITIVE_INFINITY,
    });
    assert.equal(d.curiosity, 1);
    assert.equal(d.energy, 0);
    assert.ok(Number.isFinite(d.focus) && d.focus >= 0 && d.focus <= 1);
    assert.ok(Number.isFinite(d.socialDrive) && d.socialDrive >= 0 && d.socialDrive <= 1);
  });

  it("transitions idle -> resting -> sleeping on prolonged inactivity", () => {
    const personality = getPersonality("eve");
    let state = {
      state: "idle",
      drives: createDriveVector({ energy: 0.6 }),
      sinceMs: 0,
      lastTickMs: 0,
      idleMs: 0,
      sleepReason: null,
    };

    state = stepLifecycle(state, {
      now: 1_000,
      dtMs: 1_000,
      idleMs: personality.idleRestMs + 1_000,
      localHour: 14,
      personality,
      userActive: false,
    });
    assert.equal(state.state, "resting");

    state = stepLifecycle(state, {
      now: 2_000,
      dtMs: 1_000,
      idleMs: personality.idleRestMs * 3,
      localHour: 14,
      personality,
      userActive: false,
    });
    assert.equal(state.state, "sleeping");
  });

  it("transitions sleeping -> waking -> idle on user return and recovers energy while sleeping", () => {
    const personality = getPersonality("wall-e");
    let state = {
      state: "sleeping",
      drives: createDriveVector({ energy: 0.25 }),
      sinceMs: 0,
      lastTickMs: 0,
      sleepingSinceMs: 0,
      idleMs: 600_000,
      sleepReason: "inactivity",
    };

    const sleepingNext = stepLifecycle(state, {
      now: 60_000,
      dtMs: 60_000,
      idleMs: 660_000,
      localHour: 2,
      personality,
      userActive: false,
    });
    assert.equal(sleepingNext.state, "sleeping");
    assert.ok(sleepingNext.drives.energy > state.drives.energy, "energy should recover during sleep");

    const waking = stepLifecycle(sleepingNext, {
      now: 61_000,
      dtMs: 1_000,
      idleMs: 0,
      localHour: 2,
      personality,
      userActive: true,
    });
    assert.equal(waking.state, "waking");

    const awake = stepLifecycle(waking, {
      now: 66_000,
      dtMs: 5_000,
      idleMs: 0,
      localHour: 2,
      personality,
      userActive: true,
    });
    assert.equal(awake.state, "idle");
  });

  it("locks into sleeping when sleepingLocked is true and wakes at wakeHour", () => {
    const personality = getPersonality("eve");
    let state = {
      state: "idle",
      drives: createDriveVector({ energy: 0.8 }),
      sinceMs: 0,
      lastTickMs: 0,
      idleMs: 0,
      sleepReason: null,
    };

    state = stepLifecycle(state, {
      now: 1_000,
      dtMs: 1_000,
      idleMs: 0,
      localHour: 12,
      sleepingLocked: true,
      personality,
      userActive: true,
    });
    assert.equal(state.state, "sleeping");

    // Still locked -> stays sleeping even with userActive.
    state = stepLifecycle(state, {
      now: 2_000,
      dtMs: 1_000,
      idleMs: 0,
      localHour: personality.wakeHour,
      sleepingLocked: true,
      personality,
      userActive: true,
    });
    assert.equal(state.state, "sleeping");

    // Unlocked at wakeHour -> wakes up.
    state = stepLifecycle(state, {
      now: 3_000,
      dtMs: 1_000,
      idleMs: 600_000,
      localHour: personality.wakeHour,
      sleepingLocked: false,
      personality,
      userActive: false,
    });
    assert.equal(state.state, "waking");
  });

  it("dips energy near sleepHour due to circadian drift while staying bounded", () => {
    const personality = getPersonality("eve"); // sleepHour = 23
    const daytime = stepLifecycle(
      { state: "idle", drives: createDriveVector({ energy: 0.7 }), sinceMs: 0, lastTickMs: 0, idleMs: 0 },
      { now: 60_000, dtMs: 60_000, idleMs: 0, localHour: 12, personality, userActive: false },
    );
    const lateNight = stepLifecycle(
      { state: "idle", drives: createDriveVector({ energy: 0.7 }), sinceMs: 0, lastTickMs: 0, idleMs: 0 },
      { now: 60_000, dtMs: 60_000, idleMs: 0, localHour: 23, personality, userActive: false },
    );
    assert.ok(lateNight.drives.energy < daytime.drives.energy);
    for (const v of Object.values(lateNight.drives)) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1);
    }
  });

  it("keeps speaking and waiting states from dropping into resting during prolonged inactivity", () => {
    const personality = getPersonality("eve");
    for (const activeState of ["speaking", "waiting"]) {
      const next = stepLifecycle(
        {
          state: activeState,
          drives: createDriveVector({ energy: 0.25 }),
          sinceMs: 0,
          lastTickMs: 0,
          idleMs: personality.idleRestMs * 3,
          sleepReason: null,
        },
        {
          now: 1_000,
          dtMs: 1_000,
          idleMs: personality.idleRestMs * 3,
          localHour: 23,
          personality,
          userActive: false,
        },
      );
      assert.equal(next.state, activeState);
    }
  });

  it("round-trips serializeLifeState / deserializeLifeState and recovers from corruption", () => {
    const original = {
      state: "observing",
      drives: createDriveVector({ curiosity: 0.82, energy: 0.64, focus: 0.51, socialDrive: 0.37 }),
      sinceMs: 1000,
      lastTickMs: 2500,
      idleMs: 4000,
      sleepReason: null,
    };

    const json = serializeLifeState(original);
    assert.equal(typeof json, "string");
    const restored = deserializeLifeState(json);
    assert.equal(restored.state, "observing");
    assert.deepEqual(restored.drives, original.drives);
    assert.equal(restored.sinceMs, 1000);
    assert.equal(restored.lastTickMs, 2500);

    // Corrupted JSON string
    const fromGarbage = deserializeLifeState("{not-valid-json");
    assert.ok(LIFE_STATES.includes(fromGarbage.state));
    for (const v of Object.values(fromGarbage.drives)) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1);
    }

    // Out-of-range values & unknown state
    const fromCorrupted = deserializeLifeState(
      JSON.stringify({
        state: "exploded",
        drives: { curiosity: 99, energy: -10, focus: "bad", socialDrive: null },
        sinceMs: "nope",
        lastTickMs: null,
      }),
    );
    assert.equal(fromCorrupted.state, "idle");
    assert.equal(fromCorrupted.drives.curiosity, 1);
    assert.equal(fromCorrupted.drives.energy, 0);
    assert.ok(Number.isFinite(fromCorrupted.drives.focus) && fromCorrupted.drives.focus >= 0 && fromCorrupted.drives.focus <= 1);
    assert.ok(Number.isFinite(fromCorrupted.drives.socialDrive) && fromCorrupted.drives.socialDrive >= 0 && fromCorrupted.drives.socialDrive <= 1);
  });
});

describe("attention", () => {
  it("decays repeated identical events inside habituationWindowMs", () => {
    const tracker = createAttentionTracker({ habituationWindowMs: 60_000, maxHistory: 30 });
    const personality = getPersonality("eve");
    const event = { type: "notification", source: "slack", salience: 0.8 };

    const first = tracker.scoreEvent(event, { focusedApp: "code", userTyping: false, personality, now: 1_000 });
    const second = tracker.scoreEvent(event, { focusedApp: "code", userTyping: false, personality, now: 5_000 });
    const third = tracker.scoreEvent(event, { focusedApp: "code", userTyping: false, personality, now: 10_000 });

    assert.equal(first.habituated, false);
    assert.equal(second.habituated, true);
    assert.ok(second.salience < first.salience, "second identical event must decay");
    assert.ok(third.salience < second.salience, "third identical event must decay further");

    // After window expires, event is fresh again.
    const fresh = tracker.scoreEvent(event, { focusedApp: "code", userTyping: false, personality, now: 75_000 });
    assert.equal(fresh.habituated, false);
    assert.ok(fresh.salience > third.salience);
  });

  it("does not habituate distinct (type, source) pairs", () => {
    const tracker = createAttentionTracker({ habituationWindowMs: 60_000 });
    const a = tracker.scoreEvent({ type: "alert", source: "mail", salience: 0.8 }, { now: 1_000 });
    const b = tracker.scoreEvent({ type: "alert", source: "calendar", salience: 0.8 }, { now: 2_000 });
    assert.equal(a.habituated, false);
    assert.equal(b.habituated, false);
    assert.equal(b.salience, a.salience);
  });

  it("applies userTyping suppression multiplier", () => {
    const tracker = createAttentionTracker();
    const normal = tracker.scoreEvent({ type: "app_switch", source: "browser", salience: 0.8 }, { userTyping: false, now: 1_000 });
    const suppressed = tracker.scoreEvent({ type: "app_switch", source: "editor", salience: 0.8 }, { userTyping: true, now: 2_000 });
    assert.ok(suppressed.salience < normal.salience * 0.5);
  });
});

describe("initiative (hard overrides beat utility scores)", () => {
  const highDriveCandidate = { salience: 0.99, socialDrive: 1.0, reason: "want-to-chat" };
  const noon = new Date(2026, 5, 1, 12, 0, 0).getTime();
  const night2330 = new Date(2026, 5, 1, 23, 30, 0).getTime();
  const early0630 = new Date(2026, 5, 2, 6, 30, 0).getTime();
  const morning0800 = new Date(2026, 5, 2, 8, 0, 0).getTime();

  it("detects overnight quiet hours accurately", () => {
    const qh = { startHour: 23, endHour: 8 };
    assert.equal(isInQuietHours(night2330, qh), true);
    assert.equal(isInQuietHours(early0630, qh), true);
    assert.equal(isInQuietHours(morning0800, qh), false);
    assert.equal(isInQuietHours(noon, qh), false);
  });

  it("blocks without permission even when socialDrive === 1.0", () => {
    const res = shouldInitiate(highDriveCandidate, {
      now: noon,
      permissionGranted: false,
    });
    assert.deepEqual(res, { initiate: false, suppressedBy: "permission-denied" });
  });

  it("blocks during overnight quiet hours (23 -> 8) even when socialDrive === 1.0", () => {
    const qh = { startHour: 23, endHour: 8 };
    assert.deepEqual(
      shouldInitiate(highDriveCandidate, { now: night2330, quietHours: qh }),
      { initiate: false, suppressedBy: "quiet-hours" },
    );
    assert.deepEqual(
      shouldInitiate(highDriveCandidate, { now: early0630, quietHours: qh }),
      { initiate: false, suppressedBy: "quiet-hours" },
    );
  });

  it("blocks while userTyping is true even when socialDrive === 1.0", () => {
    const res = shouldInitiate(highDriveCandidate, { now: noon, userTyping: true });
    assert.deepEqual(res, { initiate: false, suppressedBy: "user-typing" });
  });

  it("blocks during cooldown even when socialDrive === 1.0", () => {
    const res = shouldInitiate(highDriveCandidate, {
      now: noon,
      lastInitiatedAt: noon - 60_000,
      cooldownMs: 10 * 60_000,
    });
    assert.deepEqual(res, { initiate: false, suppressedBy: "cooldown" });
  });

  it("enforces cooldown identically when now or lastInitiatedAt are Date instances", () => {
    const resDateNow = shouldInitiate(highDriveCandidate, {
      now: new Date(noon),
      lastInitiatedAt: noon - 60_000,
      cooldownMs: 10 * 60_000,
    });
    assert.deepEqual(resDateNow, { initiate: false, suppressedBy: "cooldown" });

    const resBothDates = shouldInitiate(highDriveCandidate, {
      now: new Date(noon),
      lastInitiatedAt: new Date(noon - 60_000),
      cooldownMs: 10 * 60_000,
    });
    assert.deepEqual(resBothDates, { initiate: false, suppressedBy: "cooldown" });

    const resExpiredDate = shouldInitiate(highDriveCandidate, {
      now: new Date(noon),
      lastInitiatedAt: new Date(noon - 15 * 60_000),
      cooldownMs: 10 * 60_000,
    });
    assert.deepEqual(resExpiredDate, { initiate: true });
  });

  it("blocks below threshold and allows when all gates clear", () => {
    assert.deepEqual(
      shouldInitiate({ salience: 0.4, socialDrive: 1.0 }, { now: noon, threshold: 0.65 }),
      { initiate: false, suppressedBy: "below-threshold" },
    );
    assert.deepEqual(
      shouldInitiate(highDriveCandidate, {
        now: morning0800,
        lastInitiatedAt: morning0800 - 15 * 60_000,
        quietHours: { startHour: 23, endHour: 8 },
        userTyping: false,
        permissionGranted: true,
        threshold: 0.65,
      }),
      { initiate: true },
    );
  });
});

describe("behavior engine", () => {
  it("selects explore_desktop on high curiosity / low focus / idle", () => {
    const engine = createBehaviorEngine();
    const res = engine.selectBehavior({
      drives: createDriveVector({ curiosity: 0.95, energy: 0.85, focus: 0.1, socialDrive: 0.2 }),
      context: { lifeState: "idle", idleMs: 20_000, activeGoalCount: 0, spatialContext: { fullScreen: false } },
      personality: getPersonality("wall-e"),
    });
    assert.equal(res.behavior, "explore_desktop");
    assert.equal(res.source, "utility_selected");
  });

  it("selects rest_or_sleep on low energy", () => {
    const engine = createBehaviorEngine();
    const res = engine.selectBehavior({
      drives: createDriveVector({ curiosity: 0.2, energy: 0.08, focus: 0.2, socialDrive: 0.1 }),
      context: { lifeState: "idle", idleMs: 30_000, activeGoalCount: 0 },
      personality: getPersonality("eve"),
    });
    assert.equal(res.behavior, "rest_or_sleep");
  });

  it("avoids explore_desktop and initiate_conversation during full-screen spatialContext", () => {
    const engine = createBehaviorEngine();
    const normal = engine.scoreBehaviors({
      drives: createDriveVector({ curiosity: 0.85, energy: 0.8, focus: 0.2, socialDrive: 0.8 }),
      context: { lifeState: "idle", spatialContext: { fullScreen: false } },
      personality: getPersonality("shinchan"),
    });
    const fullScreen = engine.scoreBehaviors({
      drives: createDriveVector({ curiosity: 0.85, energy: 0.8, focus: 0.2, socialDrive: 0.8 }),
      context: { lifeState: "idle", spatialContext: { fullScreen: true } },
      personality: getPersonality("shinchan"),
    });
    const getScore = (list, id) => list.find((item) => item.id === id).score;
    assert.ok(getScore(fullScreen, "explore_desktop") < getScore(normal, "explore_desktop"));
    assert.ok(getScore(fullScreen, "initiate_conversation") < getScore(normal, "initiate_conversation"));
  });

  it("prevents flip-flopping via hysteresis when challenger only beats current by 0.05 (< 0.12)", () => {
    const engine = createBehaviorEngine({ hysteresisMargin: 0.12 });
    const baseDrives = createDriveVector({ curiosity: 0.7, energy: 0.8, focus: 0.2, socialDrive: 0.2 });
    const baseContext = { lifeState: "idle", idleMs: 15_000, activeGoalCount: 0 };
    const personality = getPersonality("eve");

    const initial = engine.selectBehavior({ drives: baseDrives, context: baseContext, personality });
    assert.equal(initial.behavior, "explore_desktop");

    // Verify we can produce a challenger that beats current by ~0.05 (< 0.12)
    const scores = engine.scoreBehaviors({ drives: baseDrives, context: baseContext, personality });
    const currentScore = scores.find((s) => s.id === "explore_desktop").score;
    const slightShift = engine.selectBehavior({
      currentBehavior: "explore_desktop",
      scores: [
        { id: "observe_quietly", score: Number((currentScore + 0.05).toFixed(4)) },
        { id: "explore_desktop", score: currentScore },
      ],
      context: baseContext,
      personality,
    });
    assert.equal(slightShift.behavior, "explore_desktop");
    assert.equal(slightShift.hysteresisHeld, true);

    const bigShift = engine.selectBehavior({
      currentBehavior: "explore_desktop",
      scores: [
        { id: "observe_quietly", score: Number((currentScore + 0.2).toFixed(4)) },
        { id: "explore_desktop", score: currentScore },
      ],
      context: baseContext,
      personality,
    });
    assert.equal(bigShift.behavior, "observe_quietly");
  });

  it("penalizes repeated behaviors in scoreBehaviors via recentHistory", () => {
    const engine = createBehaviorEngine();
    const drives = createDriveVector({ curiosity: 0.75, energy: 0.75, focus: 0.25, socialDrive: 0.5 });
    const context = { lifeState: "idle", idleMs: 15_000, activeGoalCount: 0 };
    const personality = getPersonality("eve");

    const fresh = engine.scoreBehaviors({ drives, context, personality, recentHistory: [] });
    const repeated = engine.scoreBehaviors({
      drives,
      context,
      personality,
      recentHistory: ["explore_desktop", "explore_desktop", "explore_desktop"],
    });
    const getScore = (list, id) => list.find((item) => item.id === id).score;
    assert.ok(
      getScore(repeated, "explore_desktop") < getScore(fresh, "explore_desktop"),
      "repeated behavior score should be reduced by history penalty",
    );
  });

  it("enforces priority tree order: emergency_stop > user_interaction > confirm_pending > goal_update > utility_selected", () => {
    const engine = createBehaviorEngine();
    const drives = createDriveVector({ curiosity: 1, energy: 1, focus: 0, socialDrive: 1 });

    assert.equal(
      engine.selectBehavior({
        drives,
        context: { emergencyStop: true, userInteraction: true, confirmPending: true, goalUpdate: true },
      }).behavior,
      "emergency_stop",
    );
    assert.equal(
      engine.selectBehavior({
        drives,
        context: { userInteraction: true, confirmPending: true, goalUpdate: true },
      }).behavior,
      "user_interaction",
    );
    assert.equal(
      engine.selectBehavior({
        drives,
        context: { confirmPending: true, goalUpdate: true },
      }).behavior,
      "confirm_pending",
    );
    assert.equal(
      engine.selectBehavior({
        drives,
        context: { goalUpdate: true },
      }).behavior,
      "goal_update",
    );
  });
});

describe("expression", () => {
  it("always resolves clips that exist in characters.get(characterId).animations", () => {
    const states = LIFE_STATES;
    const phases = [null, "thinking", "acting", "verifying", "confirm", "done", "error"];
    for (const id of REQUIRED_PERSONALITY_IDS) {
      const charAnims = characters.get(id).animations;
      const personality = getPersonality(id);
      for (const lifeState of states) {
        for (const agentPhase of phases) {
          const expr = resolveExpression({ characterId: id, lifeState, agentPhase, personality });
          assert.ok(
            Object.hasOwn(charAnims, expr.clip),
            `${id} (${lifeState}, ${agentPhase}) returned invalid clip "${expr.clip}"`,
          );
          assert.equal(typeof expr.gazeMode, "string");
        }
      }
    }
  });

  it("prefers non-repeating valid clips when multiple match", () => {
    const personality = getPersonality("eve");
    const first = resolveExpression({
      characterId: "eve",
      lifeState: "exploring",
      personality,
      recentClips: [],
    });
    const second = resolveExpression({
      characterId: "eve",
      lifeState: "exploring",
      personality,
      recentClips: [first.clip],
    });
    assert.notEqual(second.clip, first.clip);
    assert.ok(Object.hasOwn(characters.get("eve").animations, second.clip));
  });

  it("keeps sleeping character on sleep clip even when sleep is in recentClips", () => {
    const personality = getPersonality("eve");
    const expr = resolveExpression({
      characterId: "eve",
      lifeState: "sleeping",
      personality,
      recentClips: ["sleep"],
    });
    assert.equal(expr.clip, "sleep");
  });

  it("falls back cleanly to idle for unknown character IDs", () => {
    const expr = resolveExpression({
      characterId: "unknown-mystery-bot",
      lifeState: "exploring",
      agentPhase: "done",
    });
    assert.equal(expr.clip, "idle");
    assert.equal(typeof expr.gazeMode, "string");
  });
});
