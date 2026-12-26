import { createIpcGuard } from "../safety/ipc-guard.mjs";
import { CAPABILITY_IDS, DEFAULT_REGISTRY } from "../capabilities/registry.mjs";
import { PRESETS } from "../capabilities/presets.mjs";
import { MEMORY_TYPES } from "../memory/schemas.mjs";

const ALLOWED_PREF_KEYS = new Set(["executionMode", "quietHours", "voiceEngine"]);
const VALID_EXEC_MODES = new Set(["dry-run", "guide", "drive"]);

function isValidPrefs(p) {
  if (!isPlainObj(p)) return false;
  for (const key of Object.keys(p)) {
    if (!ALLOWED_PREF_KEYS.has(key)) return false;
  }
  if (p.executionMode !== undefined && !VALID_EXEC_MODES.has(p.executionMode)) return false;
  if (p.voiceEngine !== undefined && !["sapi", "piper", "none"].includes(p.voiceEngine)) return false;
  if (p.quietHours !== undefined) {
    const q = p.quietHours;
    if (
      !isPlainObj(q) || typeof q.enabled !== "boolean" ||
      !Number.isInteger(q.start) || q.start < 0 || q.start > 23 ||
      !Number.isInteger(q.end) || q.end < 0 || q.end > 23
    ) return false;
  }
  return true;
}

// Known measured local pack sizes on disk (bytes). Null means unmeasured / external.
export const ESTIMATED_DOWNLOAD_BYTES = Object.freeze({
  "artificial-life": 0,
  "env-awareness": 0,
  memory: 0,
  "computer-control": 0,
  proactive: 0,
  "background-goals": 0,
  "cloud-ai": 0, // BYOK cloud API, no local model download required
  "screen-vision": 0, // UIA + Electron capture built-in; optional VLM is separate
  "voice-output": 0, // Windows SAPI built-in (Piper en_US-lessac-low is optional +60.3 MB)
  "voice-input": null, // Whisper model pack + Python runtime size varies (tiny/base)
  "wake-word": null, // Optional wake-word runtime/model not bundled
  "local-ai": 522_000_000, // Measured Ollama qwen3:0.6b weight size (522 MB)
  "meg-integration": null, // External MEG package
});

const PERMISSION_LABELS = Object.freeze({
  microphone: "Microphone audio capture (local STT)",
  "screen-capture": "On-demand screen capture (visual perception)",
  "computer-control": "Authorized mouse/keyboard & allowlisted app launch",
  "cloud-processing": "Send selected prompts/context to configured cloud provider",
  "meg-delegation": "Delegate coding tasks to optional MEG runtime",
});

function isPlainObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isValidStringArray(v) {
  return Array.isArray(v) && v.every(item => typeof item === "string" && item.length > 0 && item.length <= 64);
}

function inferPreset(enabledIds) {
  const sorted = [...enabledIds].sort().join(",");
  for (const [presetName, ids] of Object.entries(PRESETS)) {
    if (ids === null) continue;
    if ([...ids].sort().join(",") === sorted) return presetName;
  }
  return "custom";
}

export function createSettingsController({
  runtimeHost,
  characters = [],
  getActiveCharacter = () => characters[0]?.id ?? "bal-ganesh",
  allowedSenders = () => false,
  allowedOrigins = new Set(["file://"]),
  onEmergencyStop = async () => {},
  onTier0Command = null,
  onChat = null,
  memoryApi = null,
  goalsApi = null,
  getPrefs = () => ({ executionMode: "guide", quietHours: { enabled: false, start: 23, end: 7 } }),
  setPrefs = () => ({}),
} = {}) {
  let emergencyStopped = false;
  let lastNotice = null;
  let teardownStatus = "idle";

  const charIds = new Set(characters.map(c => c.id));

  const channels = {
    "settings:refresh": {
      validate: p => (p === undefined || isPlainObj(p) ? { ok: true } : { ok: false, error: "invalid-payload" }),
    },
    "settings:select-character": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0
          ? { ok: true }
          : { ok: false, error: "invalid-instance-id" },
    },
    "settings:toggle": {
      validate: p =>
        isPlainObj(p) &&
        typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.capabilityId === "string" && CAPABILITY_IDS.includes(p.capabilityId) &&
        typeof p.enabled === "boolean" &&
        (p.approvedPermissions === undefined || isValidStringArray(p.approvedPermissions))
          ? { ok: true }
          : { ok: false, error: "invalid-toggle-payload" },
    },
    "settings:apply-preset": {
      validate: p =>
        isPlainObj(p) &&
        typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.preset === "string" && Object.hasOwn(PRESETS, p.preset) && PRESETS[p.preset] !== null &&
        (p.approvedPermissions === undefined || isValidStringArray(p.approvedPermissions))
          ? { ok: true }
          : { ok: false, error: "invalid-preset-payload" },
    },
    "settings:restore-classic": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0
          ? { ok: true }
          : { ok: false, error: "invalid-instance-id" },
    },
    "settings:emergency-stop": {
      validate: p =>
        p === undefined || (isPlainObj(p) && (p.reason === undefined || typeof p.reason === "string"))
          ? { ok: true }
          : { ok: false, error: "invalid-emergency-payload" },
    },
    "settings:command": {
      validate: p =>
        isPlainObj(p) &&
        typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.text === "string" && p.text.trim().length > 0 && p.text.length <= 240
          ? { ok: true }
          : { ok: false, error: "invalid-command-payload" },
    },
    "settings:chat": {
      validate: p =>
        isPlainObj(p) &&
        typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.text === "string" && p.text.trim().length > 0 && p.text.length <= 2000
          ? { ok: true }
          : { ok: false, error: "invalid-chat-payload" },
    },
    "settings:memory-list": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        (p.query === undefined || typeof p.query === "string")
          ? { ok: true }
          : { ok: false, error: "invalid-memory-query" },
    },
    "settings:memory-add": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.key === "string" && p.key.trim().length > 0 && p.key.length <= 120 &&
        typeof p.content === "string" && p.content.trim().length > 0 && p.content.length <= 2000 &&
        (p.type === undefined || (typeof p.type === "string" && MEMORY_TYPES.includes(p.type)))
          ? { ok: true }
          : { ok: false, error: "invalid-memory-add" },
    },
    "settings:memory-delete": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.id === "string" && p.id.length > 0 && p.id.length <= 128
          ? { ok: true }
          : { ok: false, error: "invalid-memory-delete" },
    },
    "settings:memory-export": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0
          ? { ok: true }
          : { ok: false, error: "invalid-memory-export" },
    },
    "settings:goals-list": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0
          ? { ok: true }
          : { ok: false, error: "invalid-goals-list" },
    },
    "settings:goals-cancel": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        typeof p.id === "string" && p.id.length > 0 && p.id.length <= 128
          ? { ok: true }
          : { ok: false, error: "invalid-goals-cancel" },
    },
    "settings:set-preferences": {
      validate: p =>
        isPlainObj(p) && typeof p.instanceId === "string" && p.instanceId.length > 0 &&
        isValidPrefs(p.prefs)
          ? { ok: true }
          : { ok: false, error: "invalid-prefs-payload" },
    },
  };

  const guard = createIpcGuard({ allowedSenders, allowedOrigins, channels });

  function getSnapshot(requestedId) {
    const instanceId = requestedId && (charIds.size === 0 || charIds.has(requestedId))
      ? requestedId
      : getActiveCharacter();
    const described = runtimeHost.describeCapabilities(instanceId);
    const enabledIds = described.filter(c => c.enabled).map(c => c.id);
    let knownDownloadBytes = 0;
    let unknownDownloadCount = 0;

    const capabilities = described.map(cap => {
      const reg = DEFAULT_REGISTRY[cap.id];
      const st = runtimeHost.manager.getState(instanceId, cap.id);
      const est = Object.hasOwn(ESTIMATED_DOWNLOAD_BYTES, cap.id) ? ESTIMATED_DOWNLOAD_BYTES[cap.id] : null;
      if (cap.enabled && est !== null) knownDownloadBytes += est;
      if (est === null && (cap.enabled || reg.installStatus !== "builtin")) unknownDownloadCount += 1;
      const missingDependencies = reg.dependencies.filter(dep => !runtimeHost.isEnabled(instanceId, dep));
      return {
        ...cap,
        dependencies: [...reg.dependencies],
        missingDependencies,
        installStatus: reg.installStatus,
        lastError: st.lastError ?? null,
        permissionDescriptions: cap.permissions.map(p => ({ id: p, label: PERMISSION_LABELS[p] ?? p })),
        estimatedDownloadBytes: est,
        optionalNote: cap.id === "voice-output" ? "SAPI built-in (0 MB); Piper en_US-lessac-low optional (+60.3 MB)" : null,
      };
    });

    const mem = process.memoryUsage();
    return {
      instanceId,
      characters: characters.map(c => ({ id: c.id, name: c.name })),
      preset: inferPreset(enabledIds),
      activeCount: enabledIds.length,
      totalCount: capabilities.length,
      knownDownloadBytes,
      unknownDownloadCount,
      emergencyStopped,
      quarantined: runtimeHost.manager.isQuarantined(instanceId),
      teardownStatus,
      lastNotice,
      resources: {
        rssMB: Number((mem.rss / 1048576).toFixed(1)),
        heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(1)),
        activeTimers: runtimeHost.activeTimerCount(),
      },
      capabilities,
    };
  }

  async function revokeAndDisableAllFor(instanceId) {
    const errors = [];
    const permsToRevoke = new Set();
    for (const capId of CAPABILITY_IDS) {
      if (runtimeHost.isEnabled(instanceId, capId)) {
        for (const p of DEFAULT_REGISTRY[capId].permissions) permsToRevoke.add(p);
        try {
          const res = await runtimeHost.toggleCapability(instanceId, capId, false);
          if (res && res.ok === false) errors.push(`${capId}: ${res.reason ?? res.error ?? "stop-failed"}`);
        } catch (err) {
          errors.push(`${capId}: ${err?.message ?? String(err)}`);
        }
      }
    }
    for (const perm of permsToRevoke) {
      try {
        await runtimeHost.manager.revokePermission(instanceId, perm);
      } catch (err) {
        errors.push(`revoke:${perm}: ${err?.message ?? String(err)}`);
      }
    }
    return errors;
  }

  async function restoreClassic(instanceId) {
    teardownStatus = "stopping";
    const errors = await revokeAndDisableAllFor(instanceId);
    teardownStatus = errors.length > 0 ? "error" : "idle";
    lastNotice = errors.length > 0
      ? { kind: "error", message: `Restore Classic encountered teardown errors: ${errors.join("; ")}` }
      : { kind: "info", message: `Restored Classic mode for ${instanceId} (permissions revoked).` };
    return { ok: errors.length === 0, ...(errors.length > 0 ? { errors } : {}), snapshot: getSnapshot(instanceId) };
  }

  async function triggerEmergencyStop(reason = "user-request") {
    emergencyStopped = true;
    teardownStatus = "emergency-stopping";
    const errors = [];
    const allIds = new Set([getActiveCharacter(), ...characters.map(c => c.id)]);
    for (const id of allIds) {
      errors.push(...(await revokeAndDisableAllFor(id)));
    }
    try { await onEmergencyStop(reason); } catch (err) { errors.push(`hook: ${err?.message ?? String(err)}`); }
    teardownStatus = errors.length > 0 ? "error" : "stopped";
    lastNotice = errors.length > 0
      ? { kind: "error", message: `Emergency stop (${reason}) completed with errors: ${errors.join("; ")}` }
      : { kind: "warning", message: `Emergency stop triggered (${reason}). All capabilities halted and permissions revoked.` };
    return { ok: errors.length === 0, ...(errors.length > 0 ? { errors } : {}), snapshot: getSnapshot(getActiveCharacter()) };
  }

  async function handleIpc({ senderId, frameUrl, isMainFrame, channel, payload } = {}) {
    const check = guard.assertMessage({ senderId, frameUrl, isMainFrame, channel, payload });
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }

    switch (channel) {
      case "settings:refresh":
        return { ok: true, snapshot: getSnapshot(payload?.instanceId) };

      case "settings:select-character":
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        return { ok: true, snapshot: getSnapshot(payload.instanceId) };

      case "settings:toggle": {
        const { instanceId, capabilityId, enabled, approvedPermissions = [] } = payload;
        if (charIds.size > 0 && !charIds.has(instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        teardownStatus = enabled ? "starting" : "stopping";
        const res = await runtimeHost.toggleCapability(instanceId, capabilityId, enabled, {
          approvedPermissions,
        });
        teardownStatus = "idle";
        if (!res.ok) {
          lastNotice = {
            kind: "error",
            message: res.missingPermissions?.length
              ? `Permission required: ${res.missingPermissions.join(", ")}`
              : res.missingDependencies?.length
                ? `Enable first: ${res.missingDependencies.join(", ")}`
                : String(res.reason || res.error || "Could not update capability"),
          };
          return { ...res, snapshot: getSnapshot(instanceId) };
        }
        if (enabled && emergencyStopped) {
          emergencyStopped = false;
        }
        lastNotice = {
          kind: "info",
          message: `${DEFAULT_REGISTRY[capabilityId].title} ${enabled ? "enabled" : "disabled"} for ${instanceId}.`,
        };
        return { ok: true, snapshot: getSnapshot(instanceId) };
      }

      case "settings:apply-preset": {
        const { instanceId, preset, approvedPermissions = [] } = payload;
        if (charIds.size > 0 && !charIds.has(instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (preset === "classic") {
          return restoreClassic(instanceId);
        }
        // Check preset requirements with intra-preset dependencies treated as assumed enabled.
        const targets = PRESETS[preset];
        const assumed = new Set(targets);
        const missing = [];
        for (const capId of targets) {
          const reg = DEFAULT_REGISTRY[capId];
          const supported = reg.platforms.includes(process.platform);
          const installed = reg.installStatus !== "not-installed";
          const missingDeps = reg.dependencies.filter(dep => !assumed.has(dep) && !runtimeHost.isEnabled(instanceId, dep));
          const missingPerms = reg.permissions.filter(p => !approvedPermissions.includes(p));
          if (!supported || !installed || missingDeps.length > 0 || missingPerms.length > 0) {
            missing.push({ capId, supported, installed, missingDeps, missingPerms });
          }
        }
        if (missing.length > 0) {
          lastNotice = {
            kind: "error",
            message: `Preset "${preset}" needs explicit approval or installed packs (${missing.map(m => m.capId).join(", ")}).`,
          };
          return { ok: false, reason: "preset-requirements-unmet", missing, snapshot: getSnapshot(instanceId) };
        }
        const newlyEnabled = [];
        for (const capId of targets) {
          if (!runtimeHost.isEnabled(instanceId, capId)) {
            const res = await runtimeHost.toggleCapability(instanceId, capId, true, { approvedPermissions });
            if (!res.ok) {
              for (const prev of newlyEnabled.reverse()) {
                try { await runtimeHost.toggleCapability(instanceId, prev, false); } catch {}
              }
              lastNotice = { kind: "error", message: `Preset "${preset}" rolled back after ${capId} failed.` };
              return { ok: false, reason: "preset-enable-failed", failedCapability: capId, snapshot: getSnapshot(instanceId) };
            }
            newlyEnabled.push(capId);
          }
        }
        emergencyStopped = false;
        for (const capId of CAPABILITY_IDS) {
          if (!targets.includes(capId) && runtimeHost.isEnabled(instanceId, capId)) {
            await runtimeHost.toggleCapability(instanceId, capId, false);
          }
        }
        lastNotice = { kind: "info", message: `Applied "${preset}" preset to ${instanceId}.` };
        return { ok: true, snapshot: getSnapshot(instanceId) };
      }

      case "settings:restore-classic":
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        return restoreClassic(payload.instanceId);

      case "settings:emergency-stop":
        return triggerEmergencyStop(payload?.reason ?? "user-button");

      case "settings:command": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        const handler = onTier0Command ?? ((id, text) => runtimeHost.runDeterministicCommand(id, text));
        const res = await handler(payload.instanceId, payload.text);
        lastNotice = {
          kind: res.ok ? "info" : "error",
          message: res.ok
            ? `Executed Tier 0 command: ${res.kind ?? res.matched ?? "ok"}`
            : `Not handled deterministically (${res.reason ?? "needs AI"})`,
        };
        return { ...res, snapshot: getSnapshot(payload.instanceId) };
      }

      case "settings:chat": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (!onChat) return { ok: false, reason: "chat-unavailable", snapshot: getSnapshot(payload.instanceId) };
        const res = await onChat(payload.instanceId, payload.text);
        return { ...res, snapshot: getSnapshot(payload.instanceId) };
      }

      case "settings:memory-list": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (!memoryApi) return { ok: true, items: [], snapshot: getSnapshot(payload.instanceId) };
        try {
          return { ok: true, items: memoryApi.list(payload.instanceId, payload.query ?? ""), snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), items: [], snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:memory-add": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (!runtimeHost.isEnabled(payload.instanceId, "memory")) {
          return { ok: false, reason: "memory-disabled", snapshot: getSnapshot(payload.instanceId) };
        }
        if (!memoryApi) return { ok: false, reason: "memory-unavailable", snapshot: getSnapshot(payload.instanceId) };
        try {
          const record = memoryApi.add(payload.instanceId, { type: payload.type || "semantic", key: payload.key, content: payload.content });
          return { ok: true, record, items: memoryApi.list(payload.instanceId, ""), snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:memory-delete": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (!memoryApi) return { ok: false, reason: "memory-unavailable", snapshot: getSnapshot(payload.instanceId) };
        try {
          const removed = memoryApi.remove(payload.instanceId, payload.id);
          return { ok: true, removed, items: memoryApi.list(payload.instanceId, ""), snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:memory-export": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        try {
          const exported = memoryApi ? memoryApi.exportAll(payload.instanceId) : [];
          return { ok: true, exported, snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:goals-list": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        try {
          return { ok: true, goals: goalsApi ? goalsApi.list(payload.instanceId) : [], snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), goals: [], snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:goals-cancel": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        if (!goalsApi) return { ok: false, reason: "goals-unavailable", snapshot: getSnapshot(payload.instanceId) };
        try {
          const canceled = goalsApi.cancel(payload.instanceId, payload.id);
          return { ok: true, canceled, goals: goalsApi.list(payload.instanceId), snapshot: getSnapshot(payload.instanceId) };
        } catch (err) {
          return { ok: false, reason: err?.message ?? String(err), snapshot: getSnapshot(payload.instanceId) };
        }
      }

      case "settings:set-preferences": {
        if (charIds.size > 0 && !charIds.has(payload.instanceId)) {
          return { ok: false, reason: "unknown-character" };
        }
        const updated = setPrefs(payload.instanceId, payload.prefs);
        lastNotice = { kind: "info", message: `Saved preferences for ${payload.instanceId}.` };
        return { ok: true, prefs: updated ?? getPrefs(payload.instanceId), snapshot: getSnapshot(payload.instanceId) };
      }

      default:
        return { ok: false, reason: "unknown-channel" };
    }
  }

  return {
    getSnapshot,
    handleIpc,
    restoreClassic,
    triggerEmergencyStop,
  };
}
