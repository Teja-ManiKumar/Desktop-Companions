export const EXECUTION_MODES = Object.freeze(["dry-run", "guide", "drive"]);

export const ACTION_TYPES = Object.freeze([
  "move",
  "click",
  "double_click",
  "type",
  "hotkey",
  "scroll",
  "open_app",
  "annotate",
  "speak",
  "ask_user",
  "delegate_meg",
  "wait_event",
  "done",
]);

export const GUIDE_ALLOWED_ACTIONS = Object.freeze([
  "annotate",
  "speak",
  "ask_user",
  "wait_event",
  "done",
]);

export const DEFAULT_SHORTCUTS = Object.freeze({
  pushToTalk: "Ctrl+Alt+K",
  emergencyStop: "Ctrl+Alt+Shift+X",
});

const EXECUTION_MODE_SET = new Set(EXECUTION_MODES);
const ACTION_TYPE_SET = new Set(ACTION_TYPES);
const COORDINATE_ACTIONS = new Set(["move", "click", "double_click", "scroll"]);
const MOUSE_BUTTONS = new Set(["left", "right", "middle"]);

const BUDGET_KEYS = new Set(["maxActions", "maxWallMs", "maxConsecutiveNoChange"]);
const CONTEXT_KEYS = new Set([
  "companionInstanceId",
  "taskId",
  "capabilityId",
  "permissionVersion",
  "executionMode",
  "inputLeaseId",
  "deadline",
  "scope",
]);
const SCOPE_KEYS = new Set(["allowedApps", "allowedActions", "allowedDataDomains"]);
const EVENT_KEYS = new Set([
  "v",
  "type",
  "ts",
  "source",
  "data",
  "recipient",
  "taskId",
  "scope",
]);

const ACTION_KEYS = Object.freeze({
  move: new Set(["type", "x", "y"]),
  click: new Set(["type", "x", "y", "button", "label"]),
  double_click: new Set(["type", "x", "y", "button", "label"]),
  type: new Set(["type", "text", "submit"]),
  hotkey: new Set(["type", "keys"]),
  scroll: new Set(["type", "x", "y", "dy", "dx"]),
  open_app: new Set(["type", "target"]),
  annotate: new Set(["type", "x", "y", "width", "height", "text"]),
  speak: new Set(["type", "text"]),
  ask_user: new Set(["type", "question", "reason"]),
  delegate_meg: new Set(["type", "cwd", "prompt"]),
  wait_event: new Set(["type", "eventType", "timeoutMs"]),
  done: new Set(["type", "summary"]),
});

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function findUnknownKey(obj, allowedKeys) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return key;
    }
  }
  return null;
}

function validateStringArray(value) {
  if (!Array.isArray(value)) {
    return null;
  }
  for (const item of value) {
    if (!isNonEmptyString(item)) {
      return null;
    }
  }
  return Object.freeze([...value]);
}

function validateDisplays(displays) {
  if (!Array.isArray(displays) || displays.length === 0) {
    return { ok: false, error: "no-displays" };
  }
  for (const d of displays) {
    if (
      !isPlainObject(d) ||
      !isFiniteNumber(d.x) ||
      !isFiniteNumber(d.y) ||
      !isFiniteNumber(d.width) ||
      !isFiniteNumber(d.height) ||
      d.width <= 0 ||
      d.height <= 0
    ) {
      return { ok: false, error: "invalid-display" };
    }
  }
  return { ok: true, displays };
}

function isPointInDisplays(x, y, displays) {
  return displays.some(
    d => x >= d.x && x < d.x + d.width && y >= d.y && y < d.y + d.height,
  );
}

export function validateAction(action, displays) {
  if (!isPlainObject(action)) {
    return { ok: false, error: "invalid-action" };
  }
  const { type } = action;
  if (typeof type !== "string" || !ACTION_TYPE_SET.has(type)) {
    return { ok: false, error: "unknown-action-type" };
  }
  const unknownKey = findUnknownKey(action, ACTION_KEYS[type]);
  if (unknownKey !== null) {
    return { ok: false, error: `unknown-property:${unknownKey}` };
  }

  if (COORDINATE_ACTIONS.has(type)) {
    const displayCheck = validateDisplays(displays);
    if (!displayCheck.ok) {
      return displayCheck;
    }
    if (!isFiniteNumber(action.x) || !isFiniteNumber(action.y)) {
      return { ok: false, error: "invalid-coordinates" };
    }
    if (!isPointInDisplays(action.x, action.y, displayCheck.displays)) {
      return { ok: false, error: "coordinates-out-of-bounds" };
    }
  }

  switch (type) {
    case "move":
      return {
        ok: true,
        action: Object.freeze({ type: "move", x: action.x, y: action.y }),
      };

    case "click":
    case "double_click": {
      const button = action.button === undefined ? "left" : action.button;
      if (typeof button !== "string" || !MOUSE_BUTTONS.has(button)) {
        return { ok: false, error: "invalid-button" };
      }
      if (action.label !== undefined && typeof action.label !== "string") {
        return { ok: false, error: "invalid-label" };
      }
      const normalized = { type, x: action.x, y: action.y, button };
      if (action.label !== undefined) {
        normalized.label = action.label;
      }
      return { ok: true, action: Object.freeze(normalized) };
    }

    case "type": {
      if (typeof action.text !== "string") {
        return { ok: false, error: "invalid-text" };
      }
      const submit = action.submit === undefined ? false : action.submit;
      if (typeof submit !== "boolean") {
        return { ok: false, error: "invalid-submit" };
      }
      return {
        ok: true,
        action: Object.freeze({ type: "type", text: action.text, submit }),
      };
    }

    case "hotkey": {
      const keys = validateStringArray(action.keys);
      if (!keys || keys.length === 0) {
        return { ok: false, error: "invalid-keys" };
      }
      return {
        ok: true,
        action: Object.freeze({ type: "hotkey", keys }),
      };
    }

    case "scroll": {
      if (!isFiniteNumber(action.dy)) {
        return { ok: false, error: "invalid-dy" };
      }
      if (action.dx !== undefined && !isFiniteNumber(action.dx)) {
        return { ok: false, error: "invalid-dx" };
      }
      const normalized = { type: "scroll", x: action.x, y: action.y, dy: action.dy };
      if (action.dx !== undefined) {
        normalized.dx = action.dx;
      }
      return { ok: true, action: Object.freeze(normalized) };
    }

    case "open_app":
      if (!isNonEmptyString(action.target)) {
        return { ok: false, error: "invalid-target" };
      }
      return {
        ok: true,
        action: Object.freeze({ type: "open_app", target: action.target }),
      };

    case "annotate": {
      if (!isFiniteNumber(action.x) || !isFiniteNumber(action.y)) {
        return { ok: false, error: "invalid-coordinates" };
      }
      if (action.width !== undefined && (!isFiniteNumber(action.width) || action.width < 0)) {
        return { ok: false, error: "invalid-width" };
      }
      if (action.height !== undefined && (!isFiniteNumber(action.height) || action.height < 0)) {
        return { ok: false, error: "invalid-height" };
      }
      if (typeof action.text !== "string") {
        return { ok: false, error: "invalid-text" };
      }
      const normalized = { type: "annotate", x: action.x, y: action.y, text: action.text };
      if (action.width !== undefined) {
        normalized.width = action.width;
      }
      if (action.height !== undefined) {
        normalized.height = action.height;
      }
      return { ok: true, action: Object.freeze(normalized) };
    }

    case "speak":
      if (!isNonEmptyString(action.text)) {
        return { ok: false, error: "invalid-text" };
      }
      return {
        ok: true,
        action: Object.freeze({ type: "speak", text: action.text }),
      };

    case "ask_user": {
      if (!isNonEmptyString(action.question)) {
        return { ok: false, error: "invalid-question" };
      }
      if (action.reason !== undefined && typeof action.reason !== "string") {
        return { ok: false, error: "invalid-reason" };
      }
      const normalized = { type: "ask_user", question: action.question };
      if (action.reason !== undefined) {
        normalized.reason = action.reason;
      }
      return { ok: true, action: Object.freeze(normalized) };
    }

    case "delegate_meg":
      if (!isNonEmptyString(action.cwd)) {
        return { ok: false, error: "invalid-cwd" };
      }
      if (!isNonEmptyString(action.prompt)) {
        return { ok: false, error: "invalid-prompt" };
      }
      return {
        ok: true,
        action: Object.freeze({
          type: "delegate_meg",
          cwd: action.cwd,
          prompt: action.prompt,
        }),
      };

    case "wait_event": {
      if (!isNonEmptyString(action.eventType)) {
        return { ok: false, error: "invalid-event-type" };
      }
      if (
        action.timeoutMs !== undefined &&
        (!isFiniteNumber(action.timeoutMs) || action.timeoutMs <= 0)
      ) {
        return { ok: false, error: "invalid-timeout" };
      }
      const normalized = { type: "wait_event", eventType: action.eventType };
      if (action.timeoutMs !== undefined) {
        normalized.timeoutMs = action.timeoutMs;
      }
      return { ok: true, action: Object.freeze(normalized) };
    }

    case "done":
      if (typeof action.summary !== "string") {
        return { ok: false, error: "invalid-summary" };
      }
      return {
        ok: true,
        action: Object.freeze({ type: "done", summary: action.summary }),
      };

    default:
      return { ok: false, error: "unknown-action-type" };
  }
}

export function validateBudget(budget) {
  if (!isPlainObject(budget)) {
    return { ok: false, error: "invalid-budget" };
  }
  const unknownKey = findUnknownKey(budget, BUDGET_KEYS);
  if (unknownKey !== null) {
    return { ok: false, error: `unknown-property:${unknownKey}` };
  }
  if (!isPositiveInteger(budget.maxActions)) {
    return { ok: false, error: "invalid-max-actions" };
  }
  if (!isFiniteNumber(budget.maxWallMs) || budget.maxWallMs <= 0) {
    return { ok: false, error: "invalid-max-wall-ms" };
  }
  if (!isPositiveInteger(budget.maxConsecutiveNoChange)) {
    return { ok: false, error: "invalid-max-consecutive-no-change" };
  }
  return {
    ok: true,
    budget: Object.freeze({
      maxActions: budget.maxActions,
      maxWallMs: budget.maxWallMs,
      maxConsecutiveNoChange: budget.maxConsecutiveNoChange,
    }),
  };
}

export function validateExecutionContext(ctx, now = Date.now()) {
  if (!isFiniteNumber(now)) {
    return { ok: false, error: "invalid-now" };
  }
  if (!isPlainObject(ctx)) {
    return { ok: false, error: "invalid-context" };
  }
  const unknownKey = findUnknownKey(ctx, CONTEXT_KEYS);
  if (unknownKey !== null) {
    return { ok: false, error: `unknown-property:${unknownKey}` };
  }
  if (!isNonEmptyString(ctx.companionInstanceId)) {
    return { ok: false, error: "invalid-companion-instance-id" };
  }
  if (!isNonEmptyString(ctx.taskId)) {
    return { ok: false, error: "invalid-task-id" };
  }
  if (!isNonEmptyString(ctx.capabilityId)) {
    return { ok: false, error: "invalid-capability-id" };
  }
  if (!isPositiveInteger(ctx.permissionVersion)) {
    return { ok: false, error: "invalid-permission-version" };
  }
  if (typeof ctx.executionMode !== "string" || !EXECUTION_MODE_SET.has(ctx.executionMode)) {
    return { ok: false, error: "invalid-execution-mode" };
  }
  if (ctx.inputLeaseId !== null && !isNonEmptyString(ctx.inputLeaseId)) {
    return { ok: false, error: "invalid-input-lease-id" };
  }
  if (!isFiniteNumber(ctx.deadline)) {
    return { ok: false, error: "invalid-deadline" };
  }
  if (ctx.deadline <= now) {
    return { ok: false, error: "expired-deadline" };
  }
  if (!isPlainObject(ctx.scope)) {
    return { ok: false, error: "invalid-scope" };
  }
  const unknownScopeKey = findUnknownKey(ctx.scope, SCOPE_KEYS);
  if (unknownScopeKey !== null) {
    return { ok: false, error: `unknown-scope-property:${unknownScopeKey}` };
  }
  const allowedApps =
    ctx.scope.allowedApps === "*" ? "*" : validateStringArray(ctx.scope.allowedApps);
  if (allowedApps === null) {
    return { ok: false, error: "invalid-allowed-apps" };
  }
  const allowedActions = validateStringArray(ctx.scope.allowedActions);
  if (allowedActions === null) {
    return { ok: false, error: "invalid-allowed-actions" };
  }
  const allowedDataDomains = validateStringArray(ctx.scope.allowedDataDomains);
  if (allowedDataDomains === null) {
    return { ok: false, error: "invalid-allowed-data-domains" };
  }

  return {
    ok: true,
    context: Object.freeze({
      companionInstanceId: ctx.companionInstanceId,
      taskId: ctx.taskId,
      capabilityId: ctx.capabilityId,
      permissionVersion: ctx.permissionVersion,
      executionMode: ctx.executionMode,
      inputLeaseId: ctx.inputLeaseId,
      deadline: ctx.deadline,
      scope: Object.freeze({
        allowedApps,
        allowedActions,
        allowedDataDomains,
      }),
    }),
  };
}

export function validateEvent(event) {
  if (!isPlainObject(event)) {
    return { ok: false, error: "invalid-event" };
  }
  const unknownKey = findUnknownKey(event, EVENT_KEYS);
  if (unknownKey !== null) {
    return { ok: false, error: `unknown-property:${unknownKey}` };
  }
  if (event.v !== 1) {
    return { ok: false, error: "invalid-version" };
  }
  if (!isNonEmptyString(event.type)) {
    return { ok: false, error: "invalid-type" };
  }
  if (!isFiniteNumber(event.ts) || event.ts < 0) {
    return { ok: false, error: "invalid-ts" };
  }
  if (!isNonEmptyString(event.source)) {
    return { ok: false, error: "invalid-source" };
  }
  if (!isPlainObject(event.data)) {
    return { ok: false, error: "invalid-data" };
  }
  if (event.recipient !== undefined && !isNonEmptyString(event.recipient)) {
    return { ok: false, error: "invalid-recipient" };
  }
  if (event.taskId !== undefined && !isNonEmptyString(event.taskId)) {
    return { ok: false, error: "invalid-task-id" };
  }
  if (event.scope !== undefined && !isPlainObject(event.scope)) {
    return { ok: false, error: "invalid-scope" };
  }
  return { ok: true, event };
}
