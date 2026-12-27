import { randomUUID } from "node:crypto";
import { createCoordinatorPair } from "./coordinator.mjs";
import { createSupervisor } from "../safety/supervisor.mjs";
import { createWin32InputAdapter } from "./actions/platform/win32.mjs";
import { createUiaPerception } from "./perception/uia.mjs";
import { createExecutionRouter } from "./execution-router.mjs";

/**
 * Integrated, fail-closed computer-control service wired into Desktop Companions.
 * - Disabled by default (requires explicit `computer-control` capability + permission).
 * - Application allowlist is EMPTY by default; users must approve apps explicitly.
 * - Guide & Dry-run modes cannot mutate external applications.
 * - Vision-grounded real OS clicks remain disabled until explicitly verified.
 * - Coordinator lease is paired with a private trusted supervisor token.
 */
const BROWSER_PROCESSES = new Set([
  "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "arc.exe", "vivaldi.exe",
]);

export function createControlService({
  runtimeHost,
  platform = process.platform,
  inputAdapter = null,
  uiaPerception = null,
  clock = () => Date.now(),
  hasUi = false,
  allowedApps = [],
  readWindowText = null,
} = {}) {
  const { coordinator, supervisor: leaseSupervisor } = createCoordinatorPair({ clock });
  const win32 = inputAdapter ?? createWin32InputAdapter({ platform });
  const uia = uiaPerception ?? createUiaPerception({ platform, clock });
  const approvedApps = new Set(
    allowedApps.map(a => String(a).trim().toLowerCase()).filter(Boolean),
  );
  const instanceModes = new Map(); // instanceId -> "dry-run" | "guide" | "drive"
  const activeControllers = new Map(); // taskId -> AbortController
  const activePromises = new Set(); // active typeText promises awaited by emergencyStop
  let emergencyFlag = false;

  const safetySupervisor = createSupervisor({
    hasUi,
    getPermissionVersion: id => runtimeHost.manager.getPermissionVersion(id),
    isQuarantined: id =>
      runtimeHost.manager.isQuarantined(id) ||
      Boolean(leaseSupervisor.activeOwner()?.quarantined && leaseSupervisor.activeOwner()?.instanceId === id),
    now: clock,
  });

  const router = createExecutionRouter({
    supervisor: safetySupervisor,
    backends: {
      win32: async (action, { ctx, req }) => {
        if (action.type === "type") {
          const ac = new AbortController();
          activeControllers.set(ctx.taskId, ac);
          const p = win32.typeText(action.text, {
            expectedTarget: req.expectedTarget,
            signal: ac.signal,
            chunkDelayMs: req.chunkDelayMs ?? 10,
            onExecutionStopped: () => {
              leaseSupervisor.confirmStopped(ctx.companionInstanceId, ctx.inputLeaseId);
            },
          });
          activePromises.add(p);
          try {
            return await p;
          } finally {
            activePromises.delete(p);
            activeControllers.delete(ctx.taskId);
          }
        }
        // Vision-grounded coordinate clicks remain explicitly disabled.
        if (action.type === "click" && req.source === "vision") {
          return { ok: false, reason: "vision-click-disabled" };
        }
        return { ok: false, reason: `unsupported-win32-action:${action.type}` };
      },
    },
  });

  function setAllowedApps(apps = []) {
    approvedApps.clear();
    for (const a of apps) {
      const norm = String(a).trim().toLowerCase();
      if (norm) approvedApps.add(norm);
    }
    return [...approvedApps];
  }

  function getAllowedApps() {
    return [...approvedApps];
  }

  function setExecutionMode(instanceId, mode) {
    if (!["dry-run", "guide", "drive"].includes(mode)) {
      return { ok: false, reason: "invalid-execution-mode" };
    }
    instanceModes.set(instanceId, mode);
    return { ok: true, mode };
  }

  function getExecutionMode(instanceId) {
    return instanceModes.get(instanceId) ?? "guide";
  }

  async function runAuthorizedType(instanceId, { text, expectedTarget, uiaTarget = null, expectedContains = text, executionMode, signal, chunkDelayMs = 10 } = {}) {
    if (emergencyFlag) return { ok: false, reason: "emergency-stopped" };
    if (!runtimeHost.isEnabled(instanceId, "computer-control")) {
      return { ok: false, reason: "capability-disabled" };
    }
    const mode = executionMode ?? getExecutionMode(instanceId);
    const procName = String(expectedTarget?.processName ?? "").trim().toLowerCase();
    if (approvedApps.size === 0 || !approvedApps.has(procName)) {
      return { ok: false, reason: "app-not-allowlisted" };
    }
    if (mode === "drive") {
      // Fail closed if vision/untrusted caller attempts unapproved control or missing target
      if (!expectedTarget?.hwnd || !expectedTarget?.pid || !procName) {
        return { ok: false, reason: "invalid-target" };
      }
    }

    const lease = mode === "drive" ? coordinator.acquireInputLock(instanceId, { ttlMs: 15_000 }) : { ok: true, leaseId: null };
    if (!lease.ok) {
      return { ok: false, reason: lease.reason ?? "lease-unavailable", quarantined: lease.quarantined };
    }

    const taskId = randomUUID();
    const ctx = {
      companionInstanceId: instanceId,
      taskId,
      capabilityId: "computer-control",
      permissionVersion: runtimeHost.manager.getPermissionVersion(instanceId),
      executionMode: mode,
      inputLeaseId: lease.leaseId,
      deadline: clock() + 15_000,
      scope: {
        allowedApps: [...approvedApps],
        allowedActions: ["type"],
        allowedDataDomains: ["local"],
      },
    };

    let leaseSettled = !lease.leaseId;
    const onAbort = () => activeControllers.get(taskId)?.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const fg = await win32.getForegroundWindowInfo();
      if (!fg) {
        if (lease.leaseId) {
          leaseSupervisor.confirmStopped(instanceId, lease.leaseId);
          leaseSettled = true;
        }
        return { ok: false, reason: "no-foreground-window" };
      }

      const execRes = await router.execute(ctx, {
        action: { type: "type", text },
        windowInfo: {
          title: fg.title,
          processName: fg.processName,
          pid: fg.pid,
          hwnd: fg.hwnd,
          isElevated: Boolean(fg.elevated),
          isBrowser: BROWSER_PROCESSES.has(String(fg.processName ?? "").trim().toLowerCase()),
          isPrivate: false,
        },
        uiaTarget: uiaTarget ?? null,
        expectedTarget,
        availableBackends: ["win32"],
        chunkDelayMs,
      });

      if (!execRes.ok) {
        if (lease.leaseId) {
          if (execRes.releaseFailed) {
            coordinator.releaseInputLock(instanceId, lease.leaseId, { confirmedStopped: false });
          } else {
            leaseSupervisor.confirmStopped(instanceId, lease.leaseId);
          }
          leaseSettled = true;
        }
        return execRes;
      }

      if (lease.leaseId) {
        leaseSupervisor.confirmStopped(instanceId, lease.leaseId);
        leaseSettled = true;
      }

      // Semantic verification via UIA readback when configured
      let semanticVerified = null;
      let readback = null;
      if (typeof readWindowText === "function" && expectedContains) {
        readback = await readWindowText(expectedTarget.pid, expectedTarget.hwnd);
        semanticVerified = typeof readback === "string" && readback.includes(expectedContains);
      }

      return {
        ok: semanticVerified === false ? false : true,
        charsTyped: execRes.charsTyped,
        semanticVerified,
        readback,
        executionMode: mode,
        backend: execRes.backend,
      };
    } catch (err) {
      if (!leaseSettled && lease.leaseId) {
        coordinator.releaseInputLock(instanceId, lease.leaseId, { confirmedStopped: false });
        leaseSettled = true;
      }
      return { ok: false, reason: err?.message ?? String(err) };
    } finally {
      if (!leaseSettled && lease.leaseId) {
        coordinator.releaseInputLock(instanceId, lease.leaseId, { confirmedStopped: false });
      }
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function emergencyStop() {
    emergencyFlag = true;
    for (const ac of activeControllers.values()) {
      ac.abort();
    }
    if (activePromises.size > 0) {
      let capTimer;
      await Promise.race([
        Promise.allSettled([...activePromises]),
        new Promise(r => {
          capTimer = setTimeout(r, 250);
          if (typeof capTimer.unref === "function") capTimer.unref();
        }),
      ]);
      clearTimeout(capTimer);
    }
    const release = await win32.releaseAllInputs();
    const owner = leaseSupervisor.activeOwner();
    if (owner) {
      if (release.complete && activePromises.size === 0) leaseSupervisor.confirmStopped(owner.instanceId, owner.leaseId);
      else coordinator.releaseInputLock(owner.instanceId, owner.leaseId, { confirmedStopped: false });
    }
    return {
      ok: release.complete && activePromises.size === 0,
      releasedInputs: release.released,
      releaseFailed: !release.complete || activePromises.size > 0,
    };
  }

  function isQuarantined(instanceId) {
    const owner = leaseSupervisor.activeOwner();
    return Boolean(owner?.quarantined && owner.instanceId === instanceId);
  }

  function clearEmergencyStop() {
    emergencyFlag = false;
  }

  function getStatus(instanceId) {
    return {
      enabled: runtimeHost.isEnabled(instanceId, "computer-control"),
      executionMode: getExecutionMode(instanceId),
      allowedApps: [...approvedApps],
      emergencyStopped: emergencyFlag,
      leaseOwner: coordinator.activeOwner(),
      visionClicksEnabled: false,
      uiaSupported: uia.supported,
    };
  }

  return {
    runAuthorizedType,
    setAllowedApps,
    getAllowedApps,
    setExecutionMode,
    getExecutionMode,
    emergencyStop,
    clearEmergencyStop,
    getStatus,
    // Exposed strictly for trusted main-process revocation/recovery
    clearQuarantine: id => leaseSupervisor.clearQuarantine(id),
    isQuarantined,
    activeLeaseOwner: () => coordinator.activeOwner(),
    win32,
    uia,
  };
}
