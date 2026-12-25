import { CAPABILITY_IDS } from "./registry.mjs";

export const PRESETS = Object.freeze({
  classic: Object.freeze([]),
  living: Object.freeze(["artificial-life", "env-awareness"]),
  "voice-assistant": Object.freeze(["artificial-life", "local-ai", "voice-input", "voice-output"]),
  "computer-agent": Object.freeze(["local-ai", "screen-vision", "computer-control"]),
  autonomous: Object.freeze(["artificial-life", "local-ai", "env-awareness", "memory", "proactive", "background-goals"]),
  full: Object.freeze([...CAPABILITY_IDS]),
  custom: null,
});
