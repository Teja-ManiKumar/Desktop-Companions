import { characters } from "../characters.mjs";

const CLIP_SLOTS = Object.freeze(["greet", "curious", "celebrate", "rest", "sleep", "wake"]);

const DEFAULT_CLIPS = Object.freeze({
  greet: "idle",
  curious: "idle",
  celebrate: "idle",
  rest: "idle",
  sleep: "idle",
  wake: "idle",
});

const DEFAULT_PROFILE = Object.freeze({
  id: "default",
  displayName: "Companion",
  curiosity: 0.5,
  chattiness: 0.5,
  energyBias: 0.5,
  sleepHour: 23,
  wakeHour: 7,
  idleRestMs: 180_000,
  voiceId: "default-neutral",
  preferredClips: DEFAULT_CLIPS,
});

function defineProfile(profile) {
  return Object.freeze({
    ...profile,
    preferredClips: Object.freeze({ ...profile.preferredClips }),
  });
}

export const PERSONALITIES = Object.freeze({
  eve: defineProfile({
    id: "eve",
    displayName: "EVE",
    curiosity: 0.88,
    chattiness: 0.42,
    energyBias: 0.72,
    sleepHour: 23,
    wakeHour: 7,
    idleRestMs: 240_000,
    voiceId: "eve-crisp-alto",
    preferredClips: {
      greet: "wave",
      curious: "curious",
      celebrate: "excited",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  "wall-e": defineProfile({
    id: "wall-e",
    displayName: "WALL·E",
    curiosity: 0.94,
    chattiness: 0.35,
    energyBias: 0.56,
    sleepHour: 22,
    wakeHour: 6,
    idleRestMs: 180_000,
    voiceId: "walle-warm-synth",
    preferredClips: {
      greet: "wave",
      curious: "focus",
      celebrate: "dance",
      rest: "tuck",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  dot: defineProfile({
    id: "dot",
    displayName: "Dot",
    curiosity: 0.82,
    chattiness: 0.6,
    energyBias: 0.78,
    sleepHour: 23,
    wakeHour: 8,
    idleRestMs: 210_000,
    voiceId: "dot-airy-bell",
    preferredClips: {
      greet: "wave",
      curious: "peek",
      celebrate: "star_trail",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  muse: defineProfile({
    id: "muse",
    displayName: "Muse",
    curiosity: 0.74,
    chattiness: 0.72,
    energyBias: 0.65,
    sleepHour: 23,
    wakeHour: 7,
    idleRestMs: 200_000,
    voiceId: "muse-soft-lyric",
    preferredClips: {
      greet: "wave",
      curious: "peekaboo",
      celebrate: "dance",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  grok: defineProfile({
    id: "grok",
    displayName: "Grok",
    curiosity: 0.79,
    chattiness: 0.85,
    energyBias: 0.81,
    sleepHour: 0,
    wakeHour: 8,
    idleRestMs: 270_000,
    voiceId: "grok-bright-baritone",
    preferredClips: {
      greet: "wave",
      curious: "curious",
      celebrate: "hooray",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  "bal-ganesh": defineProfile({
    id: "bal-ganesh",
    displayName: "Bal Ganesh",
    curiosity: 0.68,
    chattiness: 0.58,
    energyBias: 0.62,
    sleepHour: 21,
    wakeHour: 6,
    idleRestMs: 150_000,
    voiceId: "bal-ganesh-gentle-warm",
    preferredClips: {
      greet: "bow",
      curious: "look_around",
      celebrate: "dance",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  shinchan: defineProfile({
    id: "shinchan",
    displayName: "Shinchan",
    curiosity: 0.96,
    chattiness: 0.94,
    energyBias: 0.95,
    sleepHour: 22,
    wakeHour: 8,
    idleRestMs: 300_000,
    voiceId: "shinchan-playful-tenor",
    preferredClips: {
      greet: "wave",
      curious: "screen_press",
      celebrate: "power_up",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
  snowman: defineProfile({
    id: "snowman",
    displayName: "Snowman",
    curiosity: 0.55,
    chattiness: 0.68,
    energyBias: 0.48,
    sleepHour: 21,
    wakeHour: 7,
    idleRestMs: 160_000,
    voiceId: "snowman-cozy-bass",
    preferredClips: {
      greet: "bow",
      curious: "nose_check",
      celebrate: "sunshine",
      rest: "sitting",
      sleep: "sleep",
      wake: "wake",
    },
  }),
});

function validatePreferredClips(preferredClips, animations) {
  const resolved = {};
  for (const slot of CLIP_SLOTS) {
    const candidate = preferredClips?.[slot];
    if (
      animations &&
      typeof candidate === "string" &&
      Object.hasOwn(animations, candidate)
    ) {
      resolved[slot] = candidate;
    } else {
      resolved[slot] = "idle";
    }
  }
  return Object.freeze(resolved);
}

export function getPersonality(characterId) {
  if (typeof characterId !== "string" || characterId.length === 0) {
    return DEFAULT_PROFILE;
  }

  const base = Object.hasOwn(PERSONALITIES, characterId)
    ? PERSONALITIES[characterId]
    : null;
  const charEntry = characters.get(characterId) ?? null;

  if (!base && !charEntry) {
    return DEFAULT_PROFILE;
  }

  if (!base && charEntry) {
    return Object.freeze({
      ...DEFAULT_PROFILE,
      id: characterId,
      displayName: charEntry.name || characterId,
      preferredClips: validatePreferredClips(DEFAULT_CLIPS, charEntry.animations),
    });
  }

  return Object.freeze({
    ...base,
    preferredClips: validatePreferredClips(base.preferredClips, charEntry?.animations),
  });
}
