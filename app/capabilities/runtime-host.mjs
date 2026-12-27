import path from "node:path";
import { createCapabilityManager } from "./manager.mjs";
import { createProfileStore } from "./profiles.mjs";
import { CAPABILITY_IDS, DEFAULT_REGISTRY } from "./registry.mjs";
import { routeIntent } from "../agent/router.mjs";
import { getPersonality } from "../life/personality.mjs";
import {
  createDriveVector,
  deserializeLifeState,
  serializeLifeState,
  stepLifecycle,
} from "../life/lifecycle.mjs";
import { createBehaviorEngine } from "../life/behavior.mjs";
import { resolveExpression } from "../life/expression.mjs";

const DEFAULT_TICK_MS = 500; // 2 Hz behavioral tick — zero LLM

/**
 * Thin, Classic-safe runtime host connecting Capability Manager,
 * Artificial Life Engine, and Tier 0 deterministic commands to the
 * Electron overlay without altering Classic default behavior.
 */
export function createRuntimeHost({
  userDataDir,
  platform = process.platform,
  clock = () => Date.now(),
  tickIntervalMs = DEFAULT_TICK_MS,
  aliases = {},
  onClip = () => {},
  onAction = () => {},
  onError = () => {},
  onRevokeControl = async () => ({ confirmedStopped: true }),
  isPackInstalled = null,
  readIdleMs = () => 0,
  readUserActive = () => false,
  readLocalHour = () => new Date(clock()).getHours(),
  readSpatialContext = () => null,
} = {}) {
  const profilesPath = path.join(userDataDir, "capability-profiles.json");
  const profiles = createProfileStore(profilesPath);
  profiles.load();

  const lifeRuntimes = new Map(); // instanceId -> { personality, behavior, state, lastClip, timer, recentClips, lastTickAt }
  let activeCharacter = null;

  const manager = createCapabilityManager({
    registry: DEFAULT_REGISTRY,
    profiles,
    platform,
    isPackInstalled,
    onUnloadOwnedModel: async () => {},
    onRevokeControl: async (instanceId, info) => {
      const res = await onRevokeControl(instanceId, info);
      persistDesiredCapabilities(instanceId);
      return res;
    },
  });

  function persistDesiredCapabilities(instanceId) {
    try {
      const existing = profiles.getInstance(instanceId);
      const desiredCapabilities = CAPABILITY_IDS.filter(id => manager.isEnabled(instanceId, id));
      profiles.setInstance(instanceId, {
        ...existing,
        desiredCapabilities,
      });
      profiles.save();
    } catch (err) {
      onError(instanceId, "profiles", err);
    }
  }

  const originalRevokePermission = manager.revokePermission.bind(manager);
  manager.revokePermission = async (instanceId, permission) => {
    const res = await originalRevokePermission(instanceId, permission);
    persistDesiredCapabilities(instanceId);
    return res;
  };

  function getPersistedCapabilities(instanceId) {
    return [...(profiles.getInstance(instanceId)?.desiredCapabilities ?? [])];
  }

  function getInstallStatus(capabilityId) {
    const live = typeof isPackInstalled === "function" ? isPackInstalled(capabilityId) : null;
    if (live === true) return "installed";
    if (live === false) return "not-installed";
    return DEFAULT_REGISTRY[capabilityId]?.installStatus ?? "not-installed";
  }

  function stopTimer(rt) {
    if (rt?.timer) {
      clearInterval(rt.timer);
      rt.timer = null;
    }
  }

  function persistLifeState(instanceId, state) {
    const existing = profiles.getInstance(instanceId);
    profiles.setInstance(instanceId, {
      ...existing,
      overrides: {
        ...(existing.overrides || {}),
        lifeState: serializeLifeState(state),
      },
    });
    profiles.save();
  }

  function getSavedLifeState(instanceId) {
    const raw = profiles.getInstance(instanceId)?.overrides?.lifeState;
    if (!raw) return null;
    try {
      return deserializeLifeState(raw);
    } catch {
      return null;
    }
  }

  function startTimerFor(instanceId) {
    const rt = lifeRuntimes.get(instanceId);
    if (!rt || rt.timer) return;
    if (activeCharacter && activeCharacter !== instanceId) return;
    rt.lastTickAt = clock(); // prevent paused gap jump on resume
    rt.timer = setInterval(() => {
      try {
        stepLife(instanceId, {
          idleMs: readIdleMs(),
          localHour: readLocalHour(),
          userActive: readUserActive(),
          spatialContext: readSpatialContext(),
        });
      } catch (err) {
        onError(instanceId, "artificial-life", err);
      }
    }, tickIntervalMs);
    if (typeof rt.timer.unref === "function") rt.timer.unref();
  }

  function buildLifeFactory(instanceId) {
    return async () => {
      const now = clock();
      const personality = getPersonality(instanceId);
      const behavior = createBehaviorEngine();
      const restored = getSavedLifeState(instanceId);
      const state = restored ?? {
        state: "idle",
        drives: createDriveVector({
          curiosity: personality.curiosity,
          energy: personality.energyBias,
          focus: 0.4,
          socialDrive: personality.chattiness,
        }),
        idleMs: 0,
        sinceMs: now,
        lastTickMs: now,
      };
      const rt = {
        personality,
        behavior,
        state,
        lastClip: null,
        recentClips: [],
        lastTickAt: now,
        timer: null,
      };
      lifeRuntimes.set(instanceId, rt);
      if (!activeCharacter) activeCharacter = instanceId;
      startTimerFor(instanceId);
      return {
        stop() {
          stopTimer(rt);
          try { persistLifeState(instanceId, rt.state); } catch (err) { onError(instanceId, "artificial-life", err); }
          lifeRuntimes.delete(instanceId);
        },
        dispose() {
          stopTimer(rt);
          try { persistLifeState(instanceId, rt.state); } catch (err) { onError(instanceId, "artificial-life", err); }
          lifeRuntimes.delete(instanceId);
        },
      };
    };
  }

  function stepLife(instanceId, {
    idleMs = 0,
    localHour = 12,
    userActive = false,
    activeGoalCount = 0,
    spatialContext = null,
  } = {}) {
    const rt = lifeRuntimes.get(instanceId);
    if (!rt) return { ok: false, reason: "life-not-active" };
    const now = clock();
    const dtMs = Math.max(0, now - rt.lastTickAt);
    rt.lastTickAt = now;
    const normalizedSpatial = spatialContext
      ? { ...spatialContext, fullScreen: Boolean(spatialContext.fullScreen ?? spatialContext.isFullscreen) }
      : null;
    const next = stepLifecycle(rt.state, {
      now,
      dtMs,
      idleMs,
      activeGoalCount,
      localHour,
      personality: rt.personality,
      userActive,
      spatialContext: normalizedSpatial,
    });
    rt.state = next;
    const choice = rt.behavior.selectBehavior({
      drives: next.drives,
      context: { spatialContext: normalizedSpatial },
      personality: rt.personality,
    });
    const expr = resolveExpression({
      characterId: instanceId,
      lifeState: next.state,
      personality: rt.personality,
      recentClips: rt.recentClips,
    });
    if (expr.clip !== rt.lastClip) {
      const applied = onClip(instanceId, expr.clip, { state: next.state, behavior: choice.behavior, gazeMode: expr.gazeMode });
      if (applied !== false) {
        rt.lastClip = expr.clip;
        rt.recentClips = [...rt.recentClips.slice(-4), expr.clip];
      }
    }
    return {
      ok: true,
      state: next.state,
      drives: next.drives,
      behavior: choice.behavior,
      clip: expr.clip,
      gazeMode: expr.gazeMode,
    };
  }

  function factoryFor(instanceId, capabilityId, customFactory) {
    return capabilityId === "artificial-life"
      ? buildLifeFactory(instanceId)
      : (customFactory ?? (async () => ({ stop() {} })));
  }

  async function toggleCapability(instanceId, capabilityId, enabled, options = {}) {
    if (!CAPABILITY_IDS.includes(capabilityId)) {
      return { ok: false, reason: "unknown-capability" };
    }
    let res;
    if (!enabled) {
      res = await manager.disable(instanceId, capabilityId);
    } else {
      res = await manager.enable(instanceId, capabilityId, {
        approvedPermissions: options.approvedPermissions ?? [],
        factory: factoryFor(instanceId, capabilityId, options.factory),
        signal: options.signal,
      });
    }
    if (res?.ok) persistDesiredCapabilities(instanceId);
    return res;
  }

  async function applyPreset(instanceId, presetId, { approvedPermissions = [] } = {}) {
    const factories = Object.fromEntries(
      CAPABILITY_IDS.map(id => [id, factoryFor(instanceId, id)]),
    );
    const res = await manager.applyPreset(instanceId, presetId, {
      approvedPermissions,
      factories,
    });
    if (res?.ok) {
      try { profiles.save(); } catch (err) { onError(instanceId, "profiles", err); }
    }
    return res;
  }

  function setActiveCharacter(instanceId) {
    activeCharacter = instanceId;
    for (const [id, rt] of lifeRuntimes.entries()) {
      if (id === instanceId) startTimerFor(id);
      else stopTimer(rt);
    }
  }

  async function runDeterministicCommand(instanceId, text) {
    const routed = routeIntent(text, aliases);
    if (routed.tier !== 0) {
      return { ok: false, tier: routed.tier, reason: routed.reason };
    }
    const action = routed.action;
    if (action?.type === "open_app") {
      if (!manager.isEnabled(instanceId, "computer-control")) {
        return { ok: false, tier: 0, reason: "capability-disabled" };
      }
      const opCheck = manager.resolveOperation(instanceId, "computer-control", "open_app");
      if (!opCheck.ok) {
        return { ok: false, tier: 0, reason: "missing-permission", details: opCheck };
      }
    }
    try {
      onAction(instanceId, action);
    } catch (err) {
      onError(instanceId, "tier0-command", err);
      return { ok: false, tier: 0, reason: "handler-error" };
    }
    return { ok: true, tier: 0, action, matched: routed.matched };
  }

  function describeCapabilities(instanceId) {
    return CAPABILITY_IDS.map(id => {
      const desc = DEFAULT_REGISTRY[id];
      const st = manager.getState(instanceId, id);
      return {
        id,
        title: desc.title,
        enabled: manager.isEnabled(instanceId, id),
        runtimeState: st.runtimeState,
        supported: desc.platforms.includes(platform),
        permissions: [...desc.permissions],
        resourceClass: desc.resourceClass,
      };
    });
  }

  function activeTimerCount() {
    let count = 0;
    for (const rt of lifeRuntimes.values()) {
      if (rt.timer) count++;
    }
    return count;
  }

  async function dispose() {
    const activeIds = new Set(lifeRuntimes.keys());
    for (const [id, rt] of [...lifeRuntimes.entries()]) {
      stopTimer(rt);
    }
    for (const id of activeIds) {
      for (const capId of CAPABILITY_IDS) {
        if (manager.isEnabled(id, capId)) {
          try { await manager.disable(id, capId); } catch (err) { onError(id, capId, err); }
        }
      }
    }
  }

  return {
    manager,
    isEnabled: (instanceId, capabilityId) => manager.isEnabled(instanceId, capabilityId),
    toggleCapability,
    applyPreset,
    getPersistedCapabilities,
    getInstallStatus,
    setActiveCharacter,
    stepLife,
    getSavedLifeState,
    runDeterministicCommand,
    describeCapabilities,
    activeTimerCount,
    dispose,
  };
}
