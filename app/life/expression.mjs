import { characters } from "../characters.mjs";

function hasValidClip(animations, clip) {
  return Boolean(animations && typeof clip === "string" && Object.hasOwn(animations, clip));
}

function candidatesForPhase(agentPhase, preferred) {
  switch (agentPhase) {
    case "thinking":
    case "planning":
      return {
        clips: ["thinking", "look_around", preferred.curious, "curious", "focus", "idle"],
        gazeMode: "up-away",
        bubbleHint: "thinking",
      };
    case "acting":
    case "executing":
    case "working":
      return {
        clips: [preferred.curious, "focus", "scan", "nod", "walking", "idle"],
        gazeMode: "target",
        bubbleHint: "working",
      };
    case "verifying":
    case "checking":
      return {
        clips: ["look_around", "curious", "scan", "thinking", "idle"],
        gazeMode: "target",
        bubbleHint: "checking",
      };
    case "confirm":
    case "confirm_pending":
      return {
        clips: [preferred.greet, "wave", "nod", "curious", "idle"],
        gazeMode: "user",
        bubbleHint: "awaiting-confirm",
      };
    case "done":
    case "success":
    case "celebrate":
      return {
        clips: [preferred.celebrate, "happy", "excited", "dance", "hooray", "nod", "idle"],
        gazeMode: "user",
        bubbleHint: "done",
      };
    case "error":
    case "failed":
      return {
        clips: ["shake", "shy", "tuck", "wobble", "idle"],
        gazeMode: "user",
        bubbleHint: "error",
      };
    default:
      return null;
  }
}

function candidatesForState(lifeState, preferred) {
  switch (lifeState) {
    case "sleeping":
      return {
        clips: [preferred.sleep, "sleep", "idle"],
        gazeMode: "closed",
        bubbleHint: "zzz",
      };
    case "waking":
      return {
        clips: [preferred.wake, "wake", preferred.greet, "wave", "idle"],
        gazeMode: "user",
        bubbleHint: "waking",
      };
    case "resting":
      return {
        clips: [preferred.rest, "sitting", "lounge", "tuck", "idle"],
        gazeMode: "relaxed",
        bubbleHint: "resting",
      };
    case "exploring":
      return {
        clips: [preferred.curious, "look_around", "curious", "walking", "glide", "scout", "scan", "idle"],
        gazeMode: "wander",
        bubbleHint: "curious",
      };
    case "observing":
      return {
        clips: ["look_around", preferred.curious, "curious", "focus", "scan", "idle"],
        gazeMode: "target",
        bubbleHint: "observing",
      };
    case "working":
      return {
        clips: ["thinking", "focus", "scan", preferred.curious, "nod", "idle"],
        gazeMode: "target",
        bubbleHint: "working",
      };
    case "speaking":
      return {
        clips: [preferred.greet, "wave", "happy", "nod", "dance", "idle"],
        gazeMode: "user",
        bubbleHint: "speaking",
      };
    case "waiting":
      return {
        clips: ["sitting", "look_around", "idle"],
        gazeMode: "user",
        bubbleHint: "waiting",
      };
    case "idle":
    default:
      return {
        clips: ["idle", "look_around", preferred.curious, preferred.rest, "sitting"],
        gazeMode: "ambient",
        bubbleHint: null,
      };
  }
}

export function resolveExpression({
  characterId,
  lifeState = "idle",
  agentPhase = null,
  personality = null,
  recentClips = [],
} = {}) {
  const animations = characters.get(characterId)?.animations ?? null;
  const preferred = personality?.preferredClips ?? {};
  const spec =
    (agentPhase ? candidatesForPhase(agentPhase, preferred) : null) ??
    candidatesForState(lifeState, preferred);

  const uniqueCandidates = [...new Set(spec.clips.filter((c) => typeof c === "string"))];
  const validClips = uniqueCandidates.filter((clip) => hasValidClip(animations, clip));

  if (validClips.length === 0) {
    return {
      clip: "idle",
      gazeMode: spec.gazeMode,
      bubbleHint: spec.bubbleHint,
    };
  }

  const recentSet = new Set(Array.isArray(recentClips) ? recentClips : []);
  const freshClip = validClips.find((clip) => !recentSet.has(clip));
  const chosen = freshClip ?? validClips[0];

  return {
    clip: chosen,
    gazeMode: spec.gazeMode,
    bubbleHint: spec.bubbleHint,
  };
}
