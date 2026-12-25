import { GUIDE_ALLOWED_ACTIONS, validateExecutionContext } from "../agent/contracts.mjs";
import { createAuditLog } from "./audit.mjs";
import { classifyRisk } from "./permissions.mjs";
import { verifyFrameSource } from "./privacy.mjs";

const GUIDE_ALLOWED_SET = new Set(GUIDE_ALLOWED_ACTIONS);

const EXTERNAL_MUTATIONS = new Set([
  "move",
  "click",
  "double_click",
  "type",
  "hotkey",
  "scroll",
  "open_app",
  "delegate_meg",
]);

const WINDOW_TARGETED_MUTATIONS = new Set([
  "move",
  "click",
  "double_click",
  "type",
  "hotkey",
  "scroll",
]);

function matchesAllowedApps(allowedApps, candidate) {
  if (allowedApps === "*") {
    return true;
  }
  if (!Array.isArray(allowedApps)) {
    return false;
  }
  const normalized = String(candidate).trim().toLowerCase();
  return allowedApps.some(app => String(app).trim().toLowerCase() === normalized);
}

/**
 * Creates the safety supervisor that gates every proposed action against a
 * validated `ExecutionContext`, cancellation, quarantine, permission version,
 * task scope, private capture binding, execution mode, and risk classification.
 */
export function createSupervisor({
  hasUi = false,
  audit = createAuditLog(),
  cancellation,
  getPermissionVersion,
  isQuarantined = () => false,
  onHoldRelease = async () => {},
  now = () => Date.now(),
} = {}) {
  let userActive = false;

  function finish(ctx, req, result, ts) {
    audit.record({
      ts,
      taskId: ctx?.taskId ?? null,
      companionInstanceId: ctx?.companionInstanceId ?? null,
      executionMode: ctx?.executionMode ?? null,
      actionType: req?.action?.type ?? null,
      processName: req?.windowInfo?.processName ?? null,
      decision: result.decision,
      reason: result.reason,
    });
    return result;
  }

  function evaluate(ctx, req = {}) {
    const ts = now();

    const validated = validateExecutionContext(ctx, ts);
    if (!validated.ok) {
      return finish(ctx, req, { decision: "deny", reason: validated.error }, ts);
    }
    const safeCtx = validated.context;

    if (cancellation?.isCancelled?.()) {
      return finish(safeCtx, req, { decision: "deny", reason: "cancelled" }, ts);
    }

    let quarantined = false;
    try {
      quarantined = Boolean(isQuarantined(safeCtx.companionInstanceId));
    } catch {
      return finish(safeCtx, req, { decision: "deny", reason: "executor-quarantined" }, ts);
    }
    if (quarantined) {
      return finish(safeCtx, req, { decision: "deny", reason: "executor-quarantined" }, ts);
    }

    if (typeof getPermissionVersion === "function") {
      let currentVersion;
      try {
        currentVersion = getPermissionVersion(safeCtx.companionInstanceId);
      } catch {
        return finish(safeCtx, req, { decision: "deny", reason: "permission-check-error" }, ts);
      }
      if (safeCtx.permissionVersion !== currentVersion) {
        return finish(safeCtx, req, { decision: "deny", reason: "stale-permission-version" }, ts);
      }
    }

    const action = req?.action;
    if (!action || typeof action !== "object" || typeof action.type !== "string" || !action.type.trim()) {
      return finish(safeCtx, req, { decision: "deny", reason: "invalid-action" }, ts);
    }

    if (!safeCtx.scope.allowedActions.includes(action.type)) {
      return finish(safeCtx, req, { decision: "deny", reason: "action-out-of-scope" }, ts);
    }

    if (safeCtx.scope.allowedApps !== "*") {
      if (WINDOW_TARGETED_MUTATIONS.has(action.type)) {
        const procName = req?.windowInfo?.processName;
        if (typeof procName !== "string" || procName.trim().length === 0) {
          return finish(safeCtx, req, { decision: "deny", reason: "missing-process-name" }, ts);
        }
        if (!matchesAllowedApps(safeCtx.scope.allowedApps, procName)) {
          return finish(safeCtx, req, { decision: "deny", reason: "app-out-of-scope" }, ts);
        }
      } else if (action.type === "open_app") {
        if (!matchesAllowedApps(safeCtx.scope.allowedApps, action.target)) {
          return finish(safeCtx, req, { decision: "deny", reason: "app-out-of-scope" }, ts);
        }
      }
    }

    if (req?.binding !== undefined && req?.binding !== null) {
      const check = verifyFrameSource(req.binding, req.frameMeta);
      if (!check.ok) {
        return finish(
          safeCtx,
          req,
          { decision: "deny", reason: "private-capture-mismatch", details: check.reason },
          ts,
        );
      }
    }

    const risk = classifyRisk({
      action,
      uiaTarget: req?.uiaTarget,
      windowInfo: req?.windowInfo,
      allowlistedApps: req?.allowlistedApps,
    });

    if (risk.tier === "deny") {
      return finish(
        safeCtx,
        req,
        { decision: "deny", reason: risk.reasons[0] ?? "denied", reasons: risk.reasons },
        ts,
      );
    }

    const isMutation = EXTERNAL_MUTATIONS.has(action.type);

    if (safeCtx.executionMode === "guide") {
      if (!GUIDE_ALLOWED_SET.has(action.type)) {
        return finish(safeCtx, req, { decision: "deny", reason: "guide-mode-read-only" }, ts);
      }
    } else if (safeCtx.executionMode === "dry-run") {
      if (isMutation) {
        return finish(safeCtx, req, { decision: "simulate", reason: "dry-run-mode" }, ts);
      }
    } else if (safeCtx.executionMode === "drive") {
      if (isMutation && (typeof safeCtx.inputLeaseId !== "string" || safeCtx.inputLeaseId.trim().length === 0)) {
        return finish(safeCtx, req, { decision: "deny", reason: "missing-input-lease" }, ts);
      }
      if (isMutation && userActive) {
        return finish(safeCtx, req, { decision: "deny", reason: "user-active" }, ts);
      }
    }

    if (risk.tier === "ask") {
      if (!hasUi) {
        return finish(
          safeCtx,
          req,
          { decision: "deny", reason: "no-ui-for-confirmation", reasons: risk.reasons },
          ts,
        );
      }
      return finish(
        safeCtx,
        req,
        { decision: "ask", reason: risk.reasons[0] ?? "confirmation-required", reasons: risk.reasons },
        ts,
      );
    }

    return finish(safeCtx, req, { decision: "allow", reason: "allowed", reasons: risk.reasons }, ts);
  }

  /**
   * Marks physical user input as active so drive-mode agent mutations pause cleanly.
   */
  function pauseForUserActivity() {
    userActive = true;
  }

  function resumeAfterUserActivity() {
    userActive = false;
  }

  function isUserActive() {
    return userActive;
  }

  async function releaseHold(ctx) {
    return onHoldRelease(ctx);
  }

  return Object.freeze({
    evaluate,
    pauseForUserActivity,
    resumeAfterUserActivity,
    isUserActive,
    releaseHold,
  });
}
