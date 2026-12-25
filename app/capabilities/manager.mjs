import { PRESETS } from "./presets.mjs";
import { DEFAULT_REGISTRY, validateRegistryGraph } from "./registry.mjs";

function getRegistryEntry(registry, capabilityId) {
  if (registry instanceof Map) {
    return registry.get(capabilityId);
  }
  return Object.hasOwn(registry, capabilityId) ? registry[capabilityId] : undefined;
}

function registryEntries(registry) {
  return registry instanceof Map ? [...registry.entries()] : Object.entries(registry);
}

async function disposeHandle(handle) {
  if (!handle || typeof handle !== "object") {
    return;
  }
  if (typeof handle.stop === "function") {
    await handle.stop();
  } else if (typeof handle.dispose === "function") {
    await handle.dispose();
  }
}

export function createCapabilityManager({
  registry = DEFAULT_REGISTRY,
  profiles,
  platform = process.platform,
  onUnloadOwnedModel = async () => {},
  onRevokeControl = async () => ({ confirmedStopped: true }),
  modelOwnership = () => "app-owned",
} = {}) {
  validateRegistryGraph(registry);

  const instanceMeta = new Map();
  const records = new Map();
  const queues = new Map();

  function recordKey(instanceId, capabilityId) {
    return `${instanceId}\0${capabilityId}`;
  }

  function getMeta(instanceId) {
    let meta = instanceMeta.get(instanceId);
    if (!meta) {
      const profilePerms = profiles ? profiles.getInstance(instanceId).approvedPermissions : [];
      meta = {
        permissionVersion: 1,
        quarantined: false,
        approvedPermissions: new Set(profilePerms),
      };
      instanceMeta.set(instanceId, meta);
    }
    return meta;
  }

  function getRecord(instanceId, capabilityId) {
    const key = recordKey(instanceId, capabilityId);
    let record = records.get(key);
    if (!record) {
      record = {
        instanceId,
        capabilityId,
        desiredState: "disabled",
        runtimeState: "disabled",
        generation: 0,
        lastError: null,
        activeHandle: null,
        handleGeneration: 0,
        abortController: null,
      };
      records.set(key, record);
    }
    return record;
  }

  function enqueue(instanceId, capabilityId, task) {
    const key = recordKey(instanceId, capabilityId);
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    queues.set(key, next.catch(() => {}));
    return next;
  }

  function getEffectivePermissions(instanceId, extraPermissions) {
    const meta = getMeta(instanceId);
    const perms = new Set(meta.approvedPermissions);
    if (profiles) {
      for (const perm of profiles.getInstance(instanceId).approvedPermissions ?? []) {
        perms.add(perm);
      }
    }
    if (Array.isArray(extraPermissions)) {
      for (const perm of extraPermissions) {
        perms.add(perm);
      }
    }
    return perms;
  }

  function isEnabled(instanceId, capabilityId) {
    return getRecord(instanceId, capabilityId).runtimeState === "enabled";
  }

  function countOtherActiveHolders(instanceId, capabilityId) {
    let count = 0;
    for (const record of records.values()) {
      if (
        record.capabilityId === capabilityId &&
        record.instanceId !== instanceId &&
        (record.runtimeState === "enabled" || record.runtimeState === "starting")
      ) {
        count += 1;
      }
    }
    return count;
  }

  function checkRequirements(instanceId, entry, requirements, approvedPermissions, { checkQuarantine = false } = {}) {
    const perms = getEffectivePermissions(instanceId, approvedPermissions);
    const missingDependencies = [];
    const missingAnyOf = [];
    const missingPermissions = [];

    for (const dep of requirements.dependencies ?? []) {
      if (!isEnabled(instanceId, dep)) {
        missingDependencies.push(dep);
      }
    }
    for (const group of requirements.anyOfDependencies ?? []) {
      if (!group.some(dep => isEnabled(instanceId, dep))) {
        missingAnyOf.push([...group]);
      }
    }
    for (const perm of requirements.permissions ?? []) {
      if (!perms.has(perm)) {
        missingPermissions.push(perm);
      }
    }

    const unsupportedPlatform = !entry.platforms.includes(platform);
    const notInstalled = entry.installStatus === "not-installed";
    const quarantined = checkQuarantine && entry.id === "computer-control" && getMeta(instanceId).quarantined;

    const ok =
      missingDependencies.length === 0 &&
      missingAnyOf.length === 0 &&
      missingPermissions.length === 0 &&
      !unsupportedPlatform &&
      !notInstalled &&
      !quarantined;

    const result = {
      ok,
      missingDependencies,
      missingAnyOf,
      missingPermissions,
      unsupportedPlatform,
      notInstalled,
    };
    if (quarantined) {
      result.quarantined = true;
    }
    return result;
  }

  function resolveEnable(instanceId, capabilityId, approvedPermissions = []) {
    const entry = getRegistryEntry(registry, capabilityId);
    if (!entry) {
      return {
        ok: false,
        missingDependencies: [],
        missingAnyOf: [],
        missingPermissions: [],
        unsupportedPlatform: false,
        notInstalled: false,
        unknownCapability: true,
      };
    }
    return checkRequirements(instanceId, entry, entry, approvedPermissions, { checkQuarantine: true });
  }

  function resolveOperation(instanceId, capabilityId, operationId, approvedPermissions) {
    const entry = getRegistryEntry(registry, capabilityId);
    if (!entry) {
      return {
        ok: false,
        missingDependencies: [],
        missingAnyOf: [],
        missingPermissions: [],
        unsupportedPlatform: false,
        notInstalled: false,
        unknownCapability: true,
      };
    }
    const opReq = entry.operationRequirements?.[operationId];
    if (!opReq) {
      return {
        ok: false,
        missingDependencies: [],
        missingAnyOf: [],
        missingPermissions: [],
        unsupportedPlatform: false,
        notInstalled: false,
        unknownOperation: true,
      };
    }
    return checkRequirements(instanceId, entry, opReq, approvedPermissions, { checkQuarantine: true });
  }

  async function teardownRecord(record, targetState, myGen) {
    const wasActive = record.activeHandle !== null || record.runtimeState === "enabled";
    const handle = record.activeHandle;
    const shouldStopHandle = handle !== null && record.handleGeneration <= myGen;

    if (shouldStopHandle) {
      record.runtimeState = "stopping";
      record.activeHandle = null;
      record.handleGeneration = 0;
      try {
        await disposeHandle(handle);
      } catch (error) {
        record.lastError = error;
      }
    }

    if (record.generation === myGen) {
      record.runtimeState = targetState;
    }

    return wasActive && shouldStopHandle;
  }

  function enable(instanceId, capabilityId, { approvedPermissions = [], factory, signal } = {}) {
    const check = resolveEnable(instanceId, capabilityId, approvedPermissions);
    if (!check.ok) {
      return Promise.resolve(check);
    }

    const record = getRecord(instanceId, capabilityId);
    if (record.runtimeState === "enabled" && record.desiredState === "enabled") {
      return Promise.resolve({ ok: true, idempotent: true });
    }

    const meta = getMeta(instanceId);
    for (const perm of approvedPermissions) {
      meta.approvedPermissions.add(perm);
    }

    record.generation += 1;
    const myGen = record.generation;
    record.desiredState = "enabled";

    return enqueue(instanceId, capabilityId, async () => {
      if (record.generation !== myGen) {
        return { ok: false, stale: true };
      }

      const recheck = resolveEnable(instanceId, capabilityId, approvedPermissions);
      if (!recheck.ok) {
        record.desiredState = "disabled";
        return recheck;
      }

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) {
          controller.abort();
        } else {
          signal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }
      record.abortController = controller;
      record.runtimeState = "starting";
      record.lastError = null;

      try {
        const handle = factory
          ? await factory({
              instanceId,
              capabilityId,
              signal: controller.signal,
              permissionVersion: meta.permissionVersion,
            })
          : null;

        if (record.generation !== myGen || controller.signal.aborted) {
          await disposeHandle(handle);
          return { ok: false, stale: true };
        }

        record.activeHandle = handle ?? {};
        record.handleGeneration = myGen;
        record.runtimeState = "enabled";
        return { ok: true };
      } catch (error) {
        if (record.generation !== myGen) {
          return { ok: false, stale: true };
        }
        record.activeHandle = null;
        record.handleGeneration = 0;
        record.runtimeState = "error";
        record.lastError = error;
        return { ok: false, error };
      } finally {
        if (signal) {
          signal.removeEventListener("abort", onExternalAbort);
        }
        if (record.abortController === controller) {
          record.abortController = null;
        }
      }
    });
  }

  function suspend(instanceId, capabilityId) {
    const record = getRecord(instanceId, capabilityId);
    if (record.runtimeState === "suspended" || record.runtimeState === "disabled") {
      return Promise.resolve({ ok: true, idempotent: true });
    }
    record.generation += 1;
    const myGen = record.generation;
    if (record.abortController) {
      record.abortController.abort();
    }

    return enqueue(instanceId, capabilityId, async () => {
      await teardownRecord(record, "suspended", myGen);
      return { ok: true };
    });
  }

  function disable(instanceId, capabilityId) {
    const record = getRecord(instanceId, capabilityId);
    const entry = getRegistryEntry(registry, capabilityId);
    const wasIdle =
      record.runtimeState === "disabled" &&
      record.desiredState === "disabled" &&
      record.activeHandle === null;

    if (wasIdle) {
      return Promise.resolve({ ok: true, idempotent: true });
    }

    record.generation += 1;
    const myGen = record.generation;
    record.desiredState = "disabled";
    if (record.abortController) {
      record.abortController.abort();
    }

    return enqueue(instanceId, capabilityId, async () => {
      const stoppedActive = await teardownRecord(record, "disabled", myGen);

      if (record.generation === myGen) {
        for (const [depId, depEntry] of registryEntries(registry)) {
          if ((depEntry.dependencies ?? []).includes(capabilityId)) {
            const depRecord = getRecord(instanceId, depId);
            if (depRecord.runtimeState === "enabled" || depRecord.runtimeState === "starting") {
              await suspend(instanceId, depId);
            }
          }
        }
      }

      if (
        stoppedActive &&
        entry &&
        entry.resourceClass === "heavy" &&
        countOtherActiveHolders(instanceId, capabilityId) === 0 &&
        modelOwnership(capabilityId) === "app-owned"
      ) {
        await onUnloadOwnedModel(capabilityId);
      }

      return { ok: true };
    });
  }

  async function revokePermission(instanceId, permission) {
    const meta = getMeta(instanceId);
    meta.permissionVersion += 1;
    meta.approvedPermissions.delete(permission);

    if (profiles) {
      const profile = profiles.getInstance(instanceId);
      profiles.setInstance(instanceId, {
        approvedPermissions: profile.approvedPermissions.filter(p => p !== permission),
      });
    }

    for (const [capId, entry] of registryEntries(registry)) {
      if ((entry.permissions ?? []).includes(permission)) {
        const rec = getRecord(instanceId, capId);
        if (rec.runtimeState === "enabled" || rec.runtimeState === "starting" || rec.runtimeState === "suspended") {
          await disable(instanceId, capId);
        }
      }
    }

    if (permission === "computer-control") {
      try {
        const result = await onRevokeControl(instanceId, {
          permission,
          permissionVersion: meta.permissionVersion,
        });
        if (!result || result.confirmedStopped === false) {
          meta.quarantined = true;
        }
      } catch {
        meta.quarantined = true;
      }
    }

    return {
      permissionVersion: meta.permissionVersion,
      quarantined: meta.quarantined,
    };
  }

  function orderCapabilities(capabilityIds) {
    const wanted = new Set(capabilityIds);
    const ordered = [];
    const visited = new Set();

    function visit(id) {
      if (visited.has(id) || !wanted.has(id)) {
        return;
      }
      visited.add(id);
      const entry = getRegistryEntry(registry, id);
      if (entry) {
        for (const dep of entry.dependencies ?? []) {
          visit(dep);
        }
      }
      ordered.push(id);
    }

    for (const id of capabilityIds) {
      visit(id);
    }
    return ordered;
  }

  async function applyPreset(instanceId, presetId, { approvedPermissions = [], factories = {} } = {}) {
    if (!Object.hasOwn(PRESETS, presetId) || PRESETS[presetId] === null) {
      return {
        ok: false,
        failedCapability: null,
        error: new Error(`Unknown or non-concrete preset: "${presetId}"`),
        rolledBack: [],
      };
    }

    const target = PRESETS[presetId];
    const targetSet = new Set(target);

    const toDisable = [];
    for (const [capId] of registryEntries(registry)) {
      const rec = getRecord(instanceId, capId);
      if (!targetSet.has(capId) && (rec.runtimeState === "enabled" || rec.runtimeState === "suspended" || rec.runtimeState === "starting")) {
        toDisable.push(capId);
      }
    }
    for (const capId of toDisable) {
      await disable(instanceId, capId);
    }

    const orderedTarget = orderCapabilities(target);
    const started = [];

    for (const capId of orderedTarget) {
      if (isEnabled(instanceId, capId)) {
        continue;
      }
      const res = await enable(instanceId, capId, {
        approvedPermissions,
        factory: factories[capId],
      });
      if (!res.ok) {
        const rolledBack = [];
        for (const startedId of [...started].reverse()) {
          await disable(instanceId, startedId);
          rolledBack.push(startedId);
        }
        return {
          ok: false,
          failedCapability: capId,
          error: res.error ?? new Error(`Failed to enable "${capId}"`),
          details: res,
          rolledBack,
        };
      }
      started.push(capId);
    }

    if (profiles) {
      profiles.setInstance(instanceId, {
        preset: presetId,
        desiredCapabilities: [...target],
        approvedPermissions: [...approvedPermissions],
      });
    }

    return { ok: true, preset: presetId, enabled: [...target], disabled: toDisable };
  }

  function getState(instanceId, capabilityId) {
    const rec = getRecord(instanceId, capabilityId);
    const meta = getMeta(instanceId);
    return {
      desiredState: rec.desiredState,
      runtimeState: rec.runtimeState,
      generation: rec.generation,
      lastError: rec.lastError,
      permissionVersion: meta.permissionVersion,
      quarantined: meta.quarantined,
    };
  }

  function getPermissionVersion(instanceId) {
    return getMeta(instanceId).permissionVersion;
  }

  function isQuarantined(instanceId) {
    return getMeta(instanceId).quarantined;
  }

  function clearQuarantine(instanceId) {
    getMeta(instanceId).quarantined = false;
  }

  function canWriteMemory(instanceId) {
    return isEnabled(instanceId, "memory");
  }

  function canRunGoals(instanceId) {
    return isEnabled(instanceId, "background-goals");
  }

  return {
    resolveEnable,
    resolveOperation,
    enable,
    suspend,
    disable,
    revokePermission,
    applyPreset,
    isEnabled,
    getState,
    getPermissionVersion,
    isQuarantined,
    clearQuarantine,
    canWriteMemory,
    canRunGoals,
  };
}
