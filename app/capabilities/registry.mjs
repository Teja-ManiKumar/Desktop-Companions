export const CAPABILITY_IDS = Object.freeze([
  "artificial-life",
  "local-ai",
  "cloud-ai",
  "voice-input",
  "voice-output",
  "screen-vision",
  "env-awareness",
  "memory",
  "computer-control",
  "proactive",
  "background-goals",
  "wake-word",
  "meg-integration",
]);

const ALL_PLATFORMS = Object.freeze(["win32", "darwin", "linux"]);

function freezeEntry(entry) {
  return Object.freeze({
    ...entry,
    dependencies: Object.freeze([...(entry.dependencies ?? [])]),
    ...(entry.anyOfDependencies
      ? { anyOfDependencies: Object.freeze(entry.anyOfDependencies.map(group => Object.freeze([...group]))) }
      : {}),
    ...(entry.operationRequirements
      ? {
          operationRequirements: Object.freeze(
            Object.fromEntries(
              Object.entries(entry.operationRequirements).map(([opId, req]) => [
                opId,
                Object.freeze({
                  ...(req.dependencies ? { dependencies: Object.freeze([...req.dependencies]) } : {}),
                  ...(req.anyOfDependencies
                    ? { anyOfDependencies: Object.freeze(req.anyOfDependencies.map(group => Object.freeze([...group]))) }
                    : {}),
                  ...(req.permissions ? { permissions: Object.freeze([...req.permissions]) } : {}),
                }),
              ]),
            ),
          ),
        }
      : {}),
    platforms: Object.freeze([...(entry.platforms ?? ALL_PLATFORMS)]),
    permissions: Object.freeze([...(entry.permissions ?? [])]),
  });
}

export const DEFAULT_REGISTRY = Object.freeze({
  "artificial-life": freezeEntry({
    id: "artificial-life",
    title: "Artificial Life",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "local-ai": freezeEntry({
    id: "local-ai",
    title: "Local AI",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "heavy",
    requiresPack: "local-model",
    installStatus: "not-installed",
  }),
  "cloud-ai": freezeEntry({
    id: "cloud-ai",
    title: "Cloud AI",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: ["cloud-processing"],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "voice-input": freezeEntry({
    id: "voice-input",
    title: "Voice Input",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: ["microphone"],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "voice-output": freezeEntry({
    id: "voice-output",
    title: "Voice Output",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "screen-vision": freezeEntry({
    id: "screen-vision",
    title: "Screen Vision",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: ["screen-capture"],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "env-awareness": freezeEntry({
    id: "env-awareness",
    title: "Environment Awareness",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "none",
    installStatus: "builtin",
  }),
  memory: freezeEntry({
    id: "memory",
    title: "Memory",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "computer-control": freezeEntry({
    id: "computer-control",
    title: "Computer Control",
    dependencies: [],
    operationRequirements: {
      open_app: { dependencies: [], permissions: ["computer-control"] },
      deterministic_command: { dependencies: [], permissions: ["computer-control"] },
      saved_routine: { dependencies: [], permissions: ["computer-control"] },
      visual_grounding: { dependencies: ["screen-vision"], permissions: ["computer-control", "screen-capture"] },
      freeform_task: { anyOfDependencies: [["local-ai", "cloud-ai"]], permissions: ["computer-control"] },
    },
    platforms: Object.freeze(["win32"]),
    permissions: ["computer-control"],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  proactive: freezeEntry({
    id: "proactive",
    title: "Proactive Behavior",
    dependencies: ["env-awareness"],
    operationRequirements: {
      battery_notice: { dependencies: ["env-awareness"], permissions: [] },
      idle_greeting: { dependencies: ["env-awareness"], permissions: [] },
      contextual_offer: { dependencies: ["env-awareness", "artificial-life"], permissions: [] },
    },
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "none",
    installStatus: "builtin",
  }),
  "background-goals": freezeEntry({
    id: "background-goals",
    title: "Background Goals",
    dependencies: [],
    operationRequirements: {
      timer: { dependencies: [], permissions: [] },
      reminder: { dependencies: [], permissions: [] },
      event_watch: { dependencies: ["env-awareness"], permissions: [] },
      autonomous_reasoning: { anyOfDependencies: [["local-ai", "cloud-ai"]], permissions: [] },
    },
    platforms: ALL_PLATFORMS,
    permissions: [],
    resourceClass: "none",
    installStatus: "builtin",
  }),
  "wake-word": freezeEntry({
    id: "wake-word",
    title: "Wake Word",
    dependencies: ["voice-input"],
    platforms: ALL_PLATFORMS,
    permissions: ["microphone"],
    resourceClass: "light",
    installStatus: "builtin",
  }),
  "meg-integration": freezeEntry({
    id: "meg-integration",
    title: "MEG Integration",
    dependencies: [],
    platforms: ALL_PLATFORMS,
    permissions: ["meg-delegation"],
    resourceClass: "light",
    installStatus: "not-installed",
  }),
});

function toEntries(registry) {
  if (registry instanceof Map) {
    return [...registry.entries()];
  }
  return Object.entries(registry);
}

function collectEdges(entry) {
  const edges = [];
  for (const dep of entry.dependencies ?? []) {
    edges.push(dep);
  }
  for (const group of entry.anyOfDependencies ?? []) {
    for (const dep of group) {
      edges.push(dep);
    }
  }
  return edges;
}

export function validateRegistryGraph(registry) {
  const entries = toEntries(registry);
  const byId = new Map(entries);

  for (const [id, entry] of byId.entries()) {
    for (const dep of collectEdges(entry)) {
      if (!byId.has(dep)) {
        throw new Error(`Capability "${id}" references unknown dependency "${dep}"`);
      }
    }
    for (const [opId, req] of Object.entries(entry.operationRequirements ?? {})) {
      for (const dep of req.dependencies ?? []) {
        if (!byId.has(dep)) {
          throw new Error(`Capability "${id}" operation "${opId}" references unknown dependency "${dep}"`);
        }
      }
      for (const group of req.anyOfDependencies ?? []) {
        for (const dep of group) {
          if (!byId.has(dep)) {
            throw new Error(`Capability "${id}" operation "${opId}" references unknown dependency "${dep}"`);
          }
        }
      }
    }
  }

  const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = done
  const stack = [];

  function visit(id) {
    const current = state.get(id) ?? 0;
    if (current === 1) {
      const cycleStart = stack.indexOf(id);
      const cycle = [...stack.slice(cycleStart), id].join(" -> ");
      throw new Error(`Detected circular capability dependency: ${cycle}`);
    }
    if (current === 2) {
      return;
    }
    state.set(id, 1);
    stack.push(id);
    for (const dep of collectEdges(byId.get(id))) {
      visit(dep);
    }
    stack.pop();
    state.set(id, 2);
  }

  for (const id of byId.keys()) {
    visit(id);
  }
  return true;
}
