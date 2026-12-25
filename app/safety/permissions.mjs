import { ACTION_TYPES, GUIDE_ALLOWED_ACTIONS } from "../agent/contracts.mjs";

const ACTION_TYPE_SET = new Set(ACTION_TYPES);
const GUIDE_ALLOWED_SET = new Set(GUIDE_ALLOWED_ACTIONS);

const SIDE_EFFECTING_MUTATIONS = new Set([
  "click",
  "double_click",
  "type",
  "hotkey",
  "scroll",
]);

const SENSITIVE_FIELD_ACTIONS = new Set([
  "click",
  "double_click",
  "type",
  "hotkey",
]);

const TERMINAL_PROCESSES = new Set([
  "powershell",
  "pwsh",
  "cmd",
  "bash",
  "wsl",
  "windowsterminal",
  "conhost",
  "wt",
]);

const PASSWORD_MANAGER_PROCESSES = new Set([
  "1password",
  "bitwarden",
  "keepass",
  "keepassxc",
  "lastpass",
  "dashlane",
  "enpass",
  "roboform",
  "nordpass",
  "protonpass",
]);

const CONSEQUENTIAL_NAME_RE =
  /\b(?:delete|remove|erase|send|submit|publish|post|buy|purchase|pay|checkout|confirm|transfer|overwrite|uninstall|format|grant|allow)\b/i;

const SECURITY_SETTINGS_TARGETS = [
  "taskmgr",
  "secpol",
  "gpedit",
  "regedit",
  "consent",
  "uac",
  "windowsdefender:",
  "ms-settings:windowsdefender",
  "ms-settings:privacy",
];

const SECURITY_TAMPERING_PATTERNS = [
  /\bnetsh\s+advfirewall\b.*\b(?:off|disable)\b/i,
  /\bSet-NetFirewallProfile\b.*\bFalse\b/i,
  /\bEnableLUA\b/i,
  /\bDisableRealtimeMonitoring\b/i,
  /\bSet-MpPreference\b.*\b-Disable/i,
  /\bsc\s+(?:stop|config)\s+WinDefend\b/i,
];

const KEY_ALIASES = Object.freeze({
  control: "ctrl",
  ctrl: "ctrl",
  alt: "alt",
  option: "alt",
  shift: "shift",
  win: "win",
  windows: "win",
  meta: "win",
  super: "win",
  cmd: "win",
  command: "win",
  del: "delete",
  delete: "delete",
  esc: "escape",
  escape: "escape",
});

const DENIED_HOTKEY_COMBOS = new Set([
  "alt+ctrl+delete",
  "ctrl+escape+shift",
  "l+win",
  "i+win",
  "win+x",
]);

function normalizeProcessName(name) {
  if (typeof name !== "string") {
    return "";
  }
  const base = name.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

function normalizeHotkeyCombo(keys) {
  if (!Array.isArray(keys) || keys.length === 0) {
    return "";
  }
  const normalized = [];
  for (const raw of keys) {
    if (typeof raw !== "string" || !raw.trim()) {
      return "";
    }
    const lower = raw.trim().toLowerCase();
    normalized.push(KEY_ALIASES[lower] ?? lower);
  }
  return [...new Set(normalized)].sort().join("+");
}

function isSecuritySettingsTarget(target) {
  if (typeof target !== "string") {
    return false;
  }
  const lower = target.trim().toLowerCase();
  const base = normalizeProcessName(target);
  return SECURITY_SETTINGS_TARGETS.some(
    pattern => base === pattern || lower.startsWith(pattern),
  );
}

function isAppAllowlisted(target, allowlist) {
  if (typeof target !== "string" || !allowlist) {
    return false;
  }
  const list = allowlist instanceof Set ? allowlist : Array.isArray(allowlist) ? allowlist : null;
  if (!list) {
    return false;
  }
  const normalizedTarget = target.trim().toLowerCase();
  const baseTarget = normalizeProcessName(target);
  for (const entry of list) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalizedEntry = entry.trim().toLowerCase();
    if (normalizedEntry === normalizedTarget || normalizeProcessName(entry) === baseTarget) {
      return true;
    }
  }
  return false;
}

/**
 * Classifies the risk tier of a proposed companion action.
 * Never trusts `action.label` and treats UIA metadata as untrusted input.
 *
 * @param {object} params
 * @param {object} params.action
 * @param {object|null|undefined} [params.uiaTarget]
 * @param {object|null|undefined} [params.windowInfo]
 * @param {Set<string>|string[]|undefined} [params.allowlistedApps]
 * @returns {{ tier: "allow" | "ask" | "deny", reasons: string[] }}
 */
export function classifyRisk({ action, uiaTarget, windowInfo, allowlistedApps } = {}) {
  if (!action || typeof action !== "object" || typeof action.type !== "string") {
    return { tier: "deny", reasons: ["invalid-action"] };
  }
  const { type } = action;
  if (!ACTION_TYPE_SET.has(type)) {
    return { tier: "deny", reasons: ["unknown-action-type"] };
  }

  const proc = normalizeProcessName(windowInfo?.processName);
  const denyReasons = [];

  if (windowInfo?.isElevated === true || windowInfo?.isUac === true || proc === "consent") {
    denyReasons.push("uipi-elevated-target");
  }
  if (windowInfo?.isSecureDesktop === true) {
    denyReasons.push("secure-desktop-blocked");
  }
  if (windowInfo?.isCompanionSecurityUi === true || windowInfo?.isSelfSecurityUi === true) {
    denyReasons.push("companion-security-ui-blocked");
  }
  if (windowInfo?.isSelfPermissionUi === true) {
    denyReasons.push("self-permission-escalation-blocked");
  }
  if (
    SENSITIVE_FIELD_ACTIONS.has(type) &&
    (windowInfo?.isPasswordManager === true || PASSWORD_MANAGER_PROCESSES.has(proc))
  ) {
    denyReasons.push("password-manager-blocked");
  }
  if (
    SENSITIVE_FIELD_ACTIONS.has(type) &&
    (uiaTarget?.isPassword === true || String(uiaTarget?.role ?? "").toLowerCase() === "password")
  ) {
    denyReasons.push("password-field-blocked");
  }
  if (type === "hotkey") {
    const combo = normalizeHotkeyCombo(action.keys);
    if (DENIED_HOTKEY_COMBOS.has(combo)) {
      denyReasons.push("security-hotkey-blocked");
    }
  }
  if (type === "open_app" && isSecuritySettingsTarget(action.target)) {
    denyReasons.push("security-settings-blocked");
  }
  if (type === "type" && typeof action.text === "string") {
    if (SECURITY_TAMPERING_PATTERNS.some(re => re.test(action.text))) {
      denyReasons.push("security-tampering-blocked");
    }
  }

  if (denyReasons.length > 0) {
    return { tier: "deny", reasons: denyReasons };
  }

  if (GUIDE_ALLOWED_SET.has(type)) {
    return { tier: "allow", reasons: [] };
  }

  const askReasons = [];

  if (SIDE_EFFECTING_MUTATIONS.has(type)) {
    const hasControlType =
      uiaTarget !== null &&
      typeof uiaTarget === "object" &&
      typeof uiaTarget.controlType === "string" &&
      uiaTarget.controlType.trim().length > 0;
    if (!hasControlType) {
      askReasons.push("unverified-target");
    }

    if (typeof uiaTarget?.name === "string" && CONSEQUENTIAL_NAME_RE.test(uiaTarget.name)) {
      askReasons.push("consequential-uia-target");
    }

    if (SENSITIVE_FIELD_ACTIONS.has(type) && TERMINAL_PROCESSES.has(proc)) {
      askReasons.push("terminal-target");
    }

    if (windowInfo?.isBrowser === true && !uiaTarget?.originVerified) {
      askReasons.push("unverified-browser-origin");
    }
  }

  if (type === "delegate_meg") {
    askReasons.push("delegate-meg-requires-approval");
  }

  if (type === "open_app") {
    const effectiveAllowlist = allowlistedApps ?? windowInfo?.allowlistedApps;
    if (!isAppAllowlisted(action.target, effectiveAllowlist)) {
      askReasons.push("open-app-not-allowlisted");
    }
  }

  if (askReasons.length > 0) {
    return { tier: "ask", reasons: askReasons };
  }

  return { tier: "allow", reasons: [] };
}
