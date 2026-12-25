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

const SECURITY_TAMPERING_SIMPLE_PATTERNS = [
  /\bEnableLUA\b/i,
  /\bDisableRealtimeMonitoring\b/i,
  /\bSet-MpPreference\b[^\r\n]{0,120}-Disable/i,
  /\bsc\s+(?:stop|config)\s+WinDefend\b/i,
];

const NETSH_ADVFIREWALL_RE = /\bnetsh\s+advfirewall\b/i;
const FIREWALL_OFF_RE = /\b(?:off|disable)\b/i;
const SET_NET_FIREWALL_RE = /\bSet-NetFirewallProfile\b/i;
const FALSE_VALUE_RE = /\bFalse\b/i;

const KEY_ALIASES = Object.freeze({
  control: "ctrl",
  ctrl: "ctrl",
  lctrl: "ctrl",
  rctrl: "ctrl",
  control_l: "ctrl",
  control_r: "ctrl",
  vk_control: "ctrl",
  vk_lcontrol: "ctrl",
  vk_rcontrol: "ctrl",
  alt: "alt",
  lalt: "alt",
  ralt: "alt",
  alt_l: "alt",
  alt_r: "alt",
  vk_menu: "alt",
  vk_lmenu: "alt",
  vk_rmenu: "alt",
  option: "alt",
  loption: "alt",
  roption: "alt",
  shift: "shift",
  lshift: "shift",
  rshift: "shift",
  shift_l: "shift",
  shift_r: "shift",
  vk_shift: "shift",
  vk_lshift: "shift",
  vk_rshift: "shift",
  win: "win",
  lwin: "win",
  rwin: "win",
  windows: "win",
  meta: "win",
  meta_l: "win",
  meta_r: "win",
  super: "win",
  super_l: "win",
  super_r: "win",
  vk_lwin: "win",
  vk_rwin: "win",
  cmd: "win",
  lcmd: "win",
  rcmd: "win",
  command: "win",
  command_l: "win",
  command_r: "win",
  del: "delete",
  delete: "delete",
  esc: "escape",
  escape: "escape",
});

const DENIED_HOTKEY_SETS = [
  ["ctrl", "alt", "delete"],
  ["ctrl", "shift", "escape"],
  ["win", "l"],
  ["win", "i"],
  ["win", "x"],
];

function hasSecurityTampering(text) {
  if (typeof text !== "string" || text.length === 0) {
    return false;
  }
  if (SECURITY_TAMPERING_SIMPLE_PATTERNS.some(re => re.test(text))) {
    return true;
  }
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (NETSH_ADVFIREWALL_RE.test(line) && FIREWALL_OFF_RE.test(line)) {
      return true;
    }
    if (SET_NET_FIREWALL_RE.test(line) && FALSE_VALUE_RE.test(line)) {
      return true;
    }
  }
  return false;
}

function normalizeUiaName(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ");
}

function normalizeProcessName(name) {
  if (typeof name !== "string") {
    return "";
  }
  const base = name.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

function parseHotkeyKeys(keys) {
  if (!Array.isArray(keys) || keys.length === 0) {
    return { ok: false, keySet: null };
  }
  const keySet = new Set();
  for (const raw of keys) {
    if (typeof raw !== "string") {
      return { ok: false, keySet: null };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, keySet: null };
    }
    const parts = trimmed.split("+");
    for (const part of parts) {
      const lower = part.trim().toLowerCase();
      if (!lower) {
        return { ok: false, keySet: null };
      }
      keySet.add(KEY_ALIASES[lower] ?? lower);
    }
  }
  return keySet.size > 0 ? { ok: true, keySet } : { ok: false, keySet: null };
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
  const normalizedTarget = target.trim().toLowerCase();
  if (!normalizedTarget) {
    return false;
  }
  const list = allowlist instanceof Set ? allowlist : Array.isArray(allowlist) ? allowlist : null;
  if (!list) {
    return false;
  }
  for (const entry of list) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalizedEntry = entry.trim().toLowerCase();
    if (!normalizedEntry) {
      continue;
    }
    if (normalizedEntry === normalizedTarget) {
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
    const parsed = parseHotkeyKeys(action.keys);
    if (!parsed.ok) {
      denyReasons.push("malformed-hotkey");
    } else if (DENIED_HOTKEY_SETS.some(combo => combo.every(k => parsed.keySet.has(k)))) {
      denyReasons.push("security-hotkey-blocked");
    }
  }
  if (type === "open_app") {
    if (isSecuritySettingsTarget(action.target)) {
      denyReasons.push("security-settings-blocked");
    }
    if (hasSecurityTampering(action.target)) {
      denyReasons.push("security-tampering-blocked");
    }
  }
  if (type === "type" && hasSecurityTampering(action.text)) {
    denyReasons.push("security-tampering-blocked");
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

    if (typeof uiaTarget?.name === "string" && CONSEQUENTIAL_NAME_RE.test(normalizeUiaName(uiaTarget.name))) {
      askReasons.push("consequential-uia-target");
    }

    if (SENSITIVE_FIELD_ACTIONS.has(type) && TERMINAL_PROCESSES.has(proc)) {
      askReasons.push("terminal-target");
    }

    if (windowInfo?.isBrowser === true && uiaTarget?.originVerified !== true) {
      askReasons.push("unverified-browser-origin");
    }
  }

  if (type === "delegate_meg") {
    askReasons.push("delegate-meg-requires-approval");
  }

  if (type === "open_app") {
    if (!isAppAllowlisted(action.target, allowlistedApps)) {
      askReasons.push("open-app-not-allowlisted");
    }
  }

  if (askReasons.length > 0) {
    return { tier: "ask", reasons: askReasons };
  }

  return { tier: "allow", reasons: [] };
}
