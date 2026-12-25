import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SHORTCUTS } from "../app/agent/contracts.mjs";
import { classifyRisk } from "../app/safety/permissions.mjs";
import {
  assertNoRetention,
  checkCloudConsent,
  createPrivateBinding,
  filterUiaTree,
  redactSensitive,
  verifyFrameSource,
} from "../app/safety/privacy.mjs";
import { createIpcGuard } from "../app/safety/ipc-guard.mjs";
import { createCancellation } from "../app/safety/cancellation.mjs";
import { createAuditLog } from "../app/safety/audit.mjs";
import { createSupervisor } from "../app/safety/supervisor.mjs";

function makeCtx(overrides = {}) {
  return {
    companionInstanceId: "comp-1",
    taskId: "task-1",
    capabilityId: "computer-control",
    permissionVersion: 3,
    executionMode: "drive",
    inputLeaseId: "lease-1",
    deadline: Date.now() + 60_000,
    scope: {
      allowedApps: ["notepad.exe"],
      allowedActions: [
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
      ],
      allowedDataDomains: ["screen"],
    },
    ...overrides,
  };
}

// ---- permissions.mjs ----

test("classifyRisk ignores spoofed action.label and fails closed on missing/ambiguous uiaTarget", () => {
  const spoofed = classifyRisk({
    action: { type: "click", x: 100, y: 100, label: "Next" },
    uiaTarget: { controlType: "Button", name: "Delete Account" },
    windowInfo: { processName: "app.exe", isElevated: false, isSecureDesktop: false },
  });
  assert.equal(spoofed.tier, "ask");
  assert.ok(spoofed.reasons.length > 0);

  const missingTarget = classifyRisk({
    action: { type: "click", x: 100, y: 100, label: "Safe Button" },
    uiaTarget: null,
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(missingTarget.tier, "ask");
  assert.ok(missingTarget.reasons.includes("unverified-target"));

  const ambiguousTarget = classifyRisk({
    action: { type: "type", text: "hello" },
    uiaTarget: { name: "Editor" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(ambiguousTarget.tier, "ask");
  assert.ok(ambiguousTarget.reasons.includes("unverified-target"));
});

test("classifyRisk hard-denies elevated, secure desktop, password fields, and security hotkeys", () => {
  const elevated = classifyRisk({
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "OK" },
    windowInfo: { processName: "installer.exe", isElevated: true },
  });
  assert.equal(elevated.tier, "deny");
  assert.ok(elevated.reasons.includes("uipi-elevated-target"));

  const secure = classifyRisk({
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "OK" },
    windowInfo: { isSecureDesktop: true },
  });
  assert.equal(secure.tier, "deny");
  assert.ok(secure.reasons.includes("secure-desktop-blocked"));

  for (const action of [
    { type: "type", text: "hunter2" },
    { type: "hotkey", keys: ["Ctrl", "V"] },
    { type: "click", x: 20, y: 20 },
  ]) {
    const pw = classifyRisk({
      action,
      uiaTarget: { controlType: "Edit", name: "Password", isPassword: true },
      windowInfo: { processName: "browser.exe" },
    });
    assert.equal(pw.tier, "deny");
    assert.ok(pw.reasons.includes("password-field-blocked"));
  }

  for (const keys of [
    ["Ctrl", "Alt", "Delete"],
    ["Ctrl", "Shift", "Escape"],
    ["Win", "L"],
  ]) {
    const hk = classifyRisk({
      action: { type: "hotkey", keys },
      uiaTarget: { controlType: "Pane", name: "Desktop" },
      windowInfo: { processName: "explorer.exe" },
    });
    assert.equal(hk.tier, "deny", `expected deny for hotkey ${keys.join("+")}`);
  }

  const selfSecurity = classifyRisk({
    action: { type: "click", x: 50, y: 50 },
    uiaTarget: { controlType: "Button", name: "Allow" },
    windowInfo: { processName: "companions.exe", isCompanionSecurityUi: true },
  });
  assert.equal(selfSecurity.tier, "deny");
});

test("classifyRisk asks on terminal typing, unverified browser origins, open_app, and allows safe actions", () => {
  for (const proc of ["powershell.exe", "pwsh", "cmd.exe", "bash", "wsl.exe", "windowsterminal", "conhost", "wt.exe"]) {
    const res = classifyRisk({
      action: { type: "type", text: "ls" },
      uiaTarget: { controlType: "Document", name: "Terminal" },
      windowInfo: { processName: proc },
    });
    assert.equal(res.tier, "ask", `expected ask for ${proc}`);
  }

  const browserUnverified = classifyRisk({
    action: { type: "click", x: 100, y: 100 },
    uiaTarget: { controlType: "Button", name: "Continue", originVerified: false },
    windowInfo: { processName: "chrome.exe", isBrowser: true },
  });
  assert.equal(browserUnverified.tier, "ask");

  const openApp = classifyRisk({
    action: { type: "open_app", target: "calc.exe" },
    uiaTarget: null,
    windowInfo: {},
  });
  assert.equal(openApp.tier, "ask");

  const delegate = classifyRisk({
    action: { type: "delegate_meg", cwd: ".", prompt: "run tests" },
    uiaTarget: null,
    windowInfo: {},
  });
  assert.equal(delegate.tier, "ask");

  for (const action of [
    { type: "annotate", x: 10, y: 10, text: "Look here" },
    { type: "speak", text: "Hello" },
    { type: "ask_user", question: "Ready?" },
    { type: "wait_event", eventType: "window.changed" },
    { type: "done", summary: "All set" },
  ]) {
    assert.equal(classifyRisk({ action }).tier, "allow");
  }

  const benignClick = classifyRisk({
    action: { type: "click", x: 100, y: 100 },
    uiaTarget: { controlType: "Button", name: "Bold", originVerified: true },
    windowInfo: { processName: "notepad.exe", isElevated: false, isSecureDesktop: false, isBrowser: false },
  });
  assert.equal(benignClick.tier, "allow");
});

// ---- privacy.mjs ----

test("filterUiaTree removes password nodes and all nested descendants without mutating input", () => {
  const input = [
    {
      id: "root",
      role: "window",
      name: "Login",
      children: [
        { id: "user", role: "textbox", name: "Username", children: [] },
        {
          id: "pw",
          role: "textbox",
          isPassword: true,
          name: "Password",
          children: [
            {
              id: "pw-child",
              role: "text",
              name: "super-secret-value",
              children: [{ id: "pw-grandchild", role: "text", name: "nested-secret" }],
            },
          ],
        },
        {
          id: "pw-role",
          role: "password",
          name: "PIN",
          children: [{ id: "pw-role-child", role: "text", name: "1234" }],
        },
        { id: "ok", role: "button", name: "Sign in" },
      ],
    },
  ];
  const snapshot = structuredClone(input);

  const filtered = filterUiaTree(input);
  assert.deepEqual(input, snapshot, "input must not be mutated");
  assert.equal(filtered.length, 1);
  assert.deepEqual(
    filtered[0].children.map(c => c.id),
    ["user", "ok"],
  );
  const serialized = JSON.stringify(filtered);
  assert.equal(serialized.includes("super-secret-value"), false);
  assert.equal(serialized.includes("nested-secret"), false);
  assert.equal(serialized.includes("1234"), false);
});

test("redactSensitive masks API keys, bearer headers, PEM blocks, kv secrets, and payment cards", () => {
  const pem = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEAtestbodydata12345",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");

  const raw = [
    "openai sk-1234567890abcdefghijklmnop",
    "google AIzaSyD1234567890abcdefghij",
    "github ghp_1234567890abcdefghijklmno",
    "ghoauth gho_1234567890abcdefghijklmno",
    "slack xoxb-1234567890-abcdef",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
    pem,
    "password=correcthorsebatterystaple",
    "passwd=myoldpass",
    "secret=topsecretvalue",
    "token=abc123tokenvalue",
    "api_key=xyz987keyvalue",
    "card 4111-1111-1111-1111",
    "amex 3782 822463 10005",
  ].join("\n");

  const redacted = redactSensitive(raw);
  for (const leak of [
    "sk-1234567890abcdefghijklmnop",
    "AIzaSyD1234567890abcdefghij",
    "ghp_1234567890abcdefghijklmno",
    "gho_1234567890abcdefghijklmno",
    "xoxb-1234567890-abcdef",
    "eyJhbGciOiJIUzI1NiJ9.payload.sig",
    "MIIEowIBAAKCAQEAtestbodydata12345",
    "correcthorsebatterystaple",
    "myoldpass",
    "topsecretvalue",
    "abc123tokenvalue",
    "xyz987keyvalue",
    "4111-1111-1111-1111",
    "3782 822463 10005",
  ]) {
    assert.equal(redacted.includes(leak), false, `expected secret redacted: ${leak}`);
  }
});

test("checkCloudConsent isolates every channel and assertNoRetention enforces no silent persistence", () => {
  const consents = { localScreen: true, localAudio: true };
  assert.equal(checkCloudConsent({ dataChannel: "localScreen", consents }).ok, true);
  assert.equal(checkCloudConsent({ dataChannel: "cloudScreen", consents }).ok, false);
  assert.equal(checkCloudConsent({ dataChannel: "cloudAudio", consents }).ok, false);
  assert.equal(checkCloudConsent({ dataChannel: "cloudText", consents }).ok, false);
  assert.equal(checkCloudConsent({ dataChannel: "unknownChannel", consents: { unknownChannel: true } }).ok, false);

  assert.doesNotThrow(() => assertNoRetention({ persistFrames: false, persistAudio: false }));
  assert.throws(() => assertNoRetention({ persistFrames: true, persistAudio: false }));
  assert.throws(() => assertNoRetention({ persistFrames: false, persistAudio: true }));
  assert.doesNotThrow(() => assertNoRetention({ persistFrames: true, persistAudio: true, explicitRetentionConsent: true }));
});

test("createPrivateBinding and verifyFrameSource fail closed on null, PID, startTime, and windowId mismatch", () => {
  assert.throws(() => createPrivateBinding({ pid: 100, startTime: 500, windowId: "w1" }));
  assert.throws(() => createPrivateBinding({ pid: 100, startTime: 500, appName: "notes" }));

  const binding = createPrivateBinding({ pid: 4242, startTime: 1700000001, windowId: "hwnd-99", appName: "notepad.exe" });
  assert.equal(verifyFrameSource(binding, { pid: 4242, startTime: 1700000001, windowId: "hwnd-99" }).ok, true);
  assert.equal(verifyFrameSource(binding, null).ok, false);
  assert.equal(verifyFrameSource(binding, { pid: 9999, startTime: 1700000001, windowId: "hwnd-99" }).ok, false);
  assert.equal(verifyFrameSource(binding, { pid: 4242, startTime: 1700000999, windowId: "hwnd-99" }).ok, false);
  assert.equal(verifyFrameSource(binding, { pid: 4242, startTime: 1700000001, windowId: "hwnd-100" }).ok, false);
});

// ---- ipc-guard.mjs ----

test("createIpcGuard validates all 5 fields: senderId, isMainFrame, origin, channel, and payload", () => {
  const guard = createIpcGuard({
    allowedSenders: new Set([7]),
    allowedOrigins: new Set(["spider://companion"]),
    channels: {
      "agent:command": {
        validate: payload =>
          payload && typeof payload.cmd === "string" && payload.cmd.length > 0
            ? { ok: true }
            : { ok: false, error: "bad-cmd" },
      },
      "overlay:hint": {
        requireMainFrame: false,
        validate: payload => (payload && typeof payload.text === "string" ? { ok: true } : { ok: false, error: "bad-text" }),
      },
    },
  });

  const valid = {
    senderId: 7,
    frameUrl: "spider://companion/index.html",
    isMainFrame: true,
    channel: "agent:command",
    payload: { cmd: "pause" },
  };
  assert.equal(guard.assertMessage(valid).ok, true);
  assert.equal(guard.assertMessage({ ...valid, senderId: 99 }).ok, false);
  assert.equal(guard.assertMessage({ ...valid, isMainFrame: false }).ok, false);
  assert.equal(guard.assertMessage({ ...valid, frameUrl: "https://evil.example/index.html" }).ok, false);
  assert.equal(guard.assertMessage({ ...valid, frameUrl: "file:///C:/evil.html" }).ok, false);
  assert.equal(guard.assertMessage({ ...valid, channel: "shell:exec" }).ok, false);
  assert.equal(guard.assertMessage({ ...valid, payload: { cmd: "" } }).ok, false);

  assert.equal(
    guard.assertMessage({
      senderId: 7,
      frameUrl: "spider://companion/sub.html",
      isMainFrame: false,
      channel: "overlay:hint",
      payload: { text: "hi" },
    }).ok,
    true,
  );
});

// ---- cancellation.mjs ----

test("createCancellation handles single/double Esc window and real OS stop latency", () => {
  let now = 1000;
  const c = createCancellation({ doubleEscWindowMs: 600, clock: () => now });

  assert.equal(c.isCancelled(), false);
  assert.equal(c.lastAbortLatencyMs(), null);

  // 1st Esc clears annotations only
  assert.deepEqual(c.handleEscape(1000), { scope: "annotations" });
  assert.equal(c.isCancelled(), false);
  assert.equal(c.signal.aborted, false);

  // 2nd Esc after 900 ms does NOT abort
  assert.deepEqual(c.handleEscape(1900), { scope: "annotations" });
  assert.equal(c.isCancelled(), false);

  // 2nd Esc within 600 ms (inclusive) aborts
  const res = c.handleEscape(2500);
  assert.equal(res.scope, "all");
  assert.equal(c.isCancelled(), true);
  assert.equal(c.signal.aborted, true);
  assert.equal(c.lastAbortLatencyMs(), null, "must not report stop latency before recordExecutionStopped()");

  assert.equal(c.recordExecutionStopped(2542), 42);
  assert.equal(c.lastAbortLatencyMs(), 42);

  // Reset gives a fresh non-aborted signal
  c.reset();
  assert.equal(c.isCancelled(), false);
  assert.equal(c.signal.aborted, false);
  assert.equal(c.lastAbortLatencyMs(), null);

  now = 5000;
  const em = c.triggerEmergency("hotkey");
  assert.equal(em.scope, "all");
  assert.equal(em.reason, "hotkey");
  assert.equal(c.isCancelled(), true);
  assert.equal(c.recordExecutionStopped(5017), 17);
  assert.equal(c.lastAbortLatencyMs(), 17);
});

// ---- audit.mjs ----

test("createAuditLog redacts string fields and enforces bounded ring buffer", () => {
  const audit = createAuditLog({ maxEntries: 3 });
  audit.record({ n: 1, text: "token=secretvalue1" });
  audit.record({ n: 2, nested: { key: "sk-1234567890abcdefghijklmnop" } });
  audit.record({ n: 3, text: "ok" });
  audit.record({ n: 4, text: "latest" });

  const all = audit.entries();
  assert.equal(all.length, 3);
  assert.deepEqual(all.map(e => e.n), [2, 3, 4]);
  assert.equal(JSON.stringify(all).includes("sk-1234567890abcdefghijklmnop"), false);
  assert.equal(audit.entries(1)[0].n, 4);

  audit.clear();
  assert.deepEqual(audit.entries(), []);
});

// ---- supervisor.mjs ----

test("supervisor enforces ExecutionContext, version, quarantine, scope, lease, modes, and hasUi fail-closed", () => {
  let version = 3;
  const quarantined = new Set();
  const audit = createAuditLog();
  const cancellation = createCancellation();

  const sup = createSupervisor({
    hasUi: false,
    audit,
    cancellation,
    getPermissionVersion: () => version,
    isQuarantined: id => quarantined.has(id),
  });

  // Invalid / expired context
  assert.equal(sup.evaluate(null, { action: { type: "speak", text: "hi" } }).decision, "deny");
  assert.equal(
    sup.evaluate(makeCtx({ deadline: Date.now() - 1 }), { action: { type: "speak", text: "hi" } }).decision,
    "deny",
  );

  // Stale permission version
  const stale = sup.evaluate(makeCtx({ permissionVersion: 2 }), { action: { type: "speak", text: "hi" } });
  assert.equal(stale.decision, "deny");
  assert.equal(stale.reason, "stale-permission-version");

  // Quarantined executor
  quarantined.add("comp-1");
  const q = sup.evaluate(makeCtx(), { action: { type: "speak", text: "hi" } });
  assert.equal(q.decision, "deny");
  assert.equal(q.reason, "executor-quarantined");
  quarantined.delete("comp-1");

  // Scope: allowedActions & allowedApps
  const outAction = sup.evaluate(
    makeCtx({ scope: { allowedApps: ["notepad.exe"], allowedActions: ["click"], allowedDataDomains: ["screen"] } }),
    { action: { type: "scroll", x: 10, y: 10, dy: -5 }, windowInfo: { processName: "notepad.exe" } },
  );
  assert.equal(outAction.decision, "deny");
  assert.equal(outAction.reason, "action-out-of-scope");

  const outApp = sup.evaluate(
    makeCtx({ scope: { allowedApps: ["notepad.exe"], allowedActions: ["click"], allowedDataDomains: ["screen"] } }),
    {
      action: { type: "click", x: 10, y: 10 },
      uiaTarget: { controlType: "Button", name: "OK" },
      windowInfo: { processName: "chrome.exe" },
    },
  );
  assert.equal(outApp.decision, "deny");
  assert.equal(outApp.reason, "app-out-of-scope");

  // Drive mode requires inputLeaseId for mutations
  const noLease = sup.evaluate(makeCtx({ executionMode: "drive", inputLeaseId: null }), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Bold" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(noLease.decision, "deny");
  assert.equal(noLease.reason, "missing-input-lease");

  // Guide mode blocks mutations but allows annotate/speak
  const guideCtx = makeCtx({ executionMode: "guide", inputLeaseId: null });
  for (const blocked of [
    { type: "move", x: 10, y: 10 },
    { type: "click", x: 10, y: 10 },
    { type: "delegate_meg", cwd: ".", prompt: "edit" },
  ]) {
    const res = sup.evaluate(guideCtx, {
      action: blocked,
      uiaTarget: { controlType: "Button", name: "OK" },
      windowInfo: { processName: "notepad.exe" },
    });
    assert.equal(res.decision, "deny");
    assert.equal(res.reason, "guide-mode-read-only");
  }
  assert.equal(sup.evaluate(guideCtx, { action: { type: "annotate", x: 1, y: 2, text: "Click" } }).decision, "allow");
  assert.equal(sup.evaluate(guideCtx, { action: { type: "speak", text: "Hi" } }).decision, "allow");

  // Dry-run simulates mutations, still enforces hard denies
  const dryCtx = makeCtx({ executionMode: "dry-run", inputLeaseId: null });
  const sim = sup.evaluate(dryCtx, {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Delete Account" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(sim.decision, "simulate");
  assert.equal(sim.reason, "dry-run-mode");

  const dryDeny = sup.evaluate(dryCtx, {
    action: { type: "type", text: "secret" },
    uiaTarget: { controlType: "Edit", name: "Password", isPassword: true },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(dryDeny.decision, "deny");

  // hasUi: false fails closed on "ask" risk
  const noUiAsk = sup.evaluate(makeCtx(), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Delete Account" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(noUiAsk.decision, "deny");
  assert.equal(noUiAsk.reason, "no-ui-for-confirmation");

  // hasUi: true returns "ask"
  const uiSup = createSupervisor({ hasUi: true, audit, cancellation, getPermissionVersion: () => version });
  const uiAsk = uiSup.evaluate(makeCtx(), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Delete Account" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(uiAsk.decision, "ask");

  // Private binding mismatch denies
  const binding = createPrivateBinding({ pid: 10, startTime: 20, windowId: "w1", appName: "notepad.exe" });
  const mismatch = sup.evaluate(makeCtx(), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Bold" },
    windowInfo: { processName: "notepad.exe" },
    binding,
    frameMeta: { pid: 10, startTime: 20, windowId: "w2" },
  });
  assert.equal(mismatch.decision, "deny");
  assert.equal(mismatch.reason, "private-capture-mismatch");

  // Cancellation denies
  cancellation.triggerEmergency("test");
  const cancelled = sup.evaluate(makeCtx(), { action: { type: "speak", text: "hi" } });
  assert.equal(cancelled.decision, "deny");
  assert.equal(cancelled.reason, "cancelled");

  assert.ok(audit.entries().length > 0);
});

test("default shortcuts do not collide with reserved OS shortcuts", () => {
  const reserved = new Set([
    "Alt+Space",
    "Alt+Shift+Space",
    "Ctrl+Alt+Shift+Space",
    "Ctrl+Shift+Escape",
  ]);
  for (const [name, combo] of Object.entries(DEFAULT_SHORTCUTS)) {
    assert.equal(reserved.has(combo), false, `${name} (${combo}) collides with reserved shortcut`);
  }
});

// ---- Security review regression tests ----

test("classifyRisk normalizes hotkey aliases, splits '+' combos, enforces subset containment, and denies malformed keys", () => {
  for (const keys of [
    ["LCtrl", "RAlt", "Delete"],
    ["VK_CONTROL", "VK_MENU", "Del"],
    ["Ctrl+Alt+Delete"],
    ["Ctrl", "Alt", "Delete", "Shift"],
    ["Win+L"],
    ["VK_LWIN", "L", "Shift"],
    ["Meta_L", "L"],
    ["Control_L", "Shift_R", "Esc"],
  ]) {
    const res = classifyRisk({
      action: { type: "hotkey", keys },
      uiaTarget: { controlType: "Pane", name: "Desktop" },
      windowInfo: { processName: "explorer.exe" },
    });
    assert.equal(res.tier, "deny", `expected deny for hotkey ${JSON.stringify(keys)}`);
    assert.ok(res.reasons.includes("security-hotkey-blocked"));
  }

  for (const malformed of [
    [],
    [""],
    ["Ctrl", ""],
    ["Ctrl+"],
    [null],
    [123],
    "Ctrl+C",
  ]) {
    const res = classifyRisk({
      action: { type: "hotkey", keys: malformed },
      uiaTarget: { controlType: "Pane", name: "Desktop" },
      windowInfo: { processName: "explorer.exe" },
    });
    assert.equal(res.tier, "deny", `expected deny for malformed hotkey ${JSON.stringify(malformed)}`);
    assert.ok(res.reasons.includes("malformed-hotkey"));
  }
});

test("classifyRisk ignores untrusted windowInfo.allowlistedApps and requires exact normalized match for open_app", () => {
  const spoofedPolicy = classifyRisk({
    action: { type: "open_app", target: "notepad.exe" },
    uiaTarget: null,
    windowInfo: { allowlistedApps: ["notepad.exe"] },
  });
  assert.equal(spoofedPolicy.tier, "ask");
  assert.ok(spoofedPolicy.reasons.includes("open-app-not-allowlisted"));

  const pathSpoof = classifyRisk({
    action: { type: "open_app", target: "C:\\Temp\\evil\\notepad.exe" },
    uiaTarget: null,
    windowInfo: {},
    allowlistedApps: ["notepad.exe"],
  });
  assert.equal(pathSpoof.tier, "ask");

  const flagSpoof = classifyRisk({
    action: { type: "open_app", target: "evil.exe /x/notepad.exe" },
    uiaTarget: null,
    windowInfo: {},
    allowlistedApps: ["notepad.exe"],
  });
  assert.equal(flagSpoof.tier, "ask");

  const emptyEntry = classifyRisk({
    action: { type: "open_app", target: "   " },
    uiaTarget: null,
    windowInfo: {},
    allowlistedApps: ["   "],
  });
  assert.equal(emptyEntry.tier, "ask");

  const exactMatch = classifyRisk({
    action: { type: "open_app", target: "Notepad.exe" },
    uiaTarget: null,
    windowInfo: {},
    allowlistedApps: ["notepad.exe"],
  });
  assert.equal(exactMatch.tier, "allow");
});

test("classifyRisk blocks security tampering in open_app.target and handles long netsh lines without ReDoS", () => {
  const tamperOpen = classifyRisk({
    action: { type: "open_app", target: "powershell.exe -Command Set-MpPreference -DisableRealtimeMonitoring $true" },
    uiaTarget: null,
    windowInfo: {},
    allowlistedApps: ["powershell.exe -Command Set-MpPreference -DisableRealtimeMonitoring $true"],
  });
  assert.equal(tamperOpen.tier, "deny");
  assert.ok(tamperOpen.reasons.includes("security-tampering-blocked"));

  const longNetsh = `netsh advfirewall ${"x".repeat(50000)}`;
  const start = performance.now();
  const res = classifyRisk({
    action: { type: "type", text: longNetsh },
    uiaTarget: { controlType: "Edit", name: "Notes" },
    windowInfo: { processName: "notepad.exe" },
  });
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 200, `expected linear time, got ${elapsed}ms`);
  assert.equal(res.tier, "allow");
});

test("classifyRisk catches snake_case/camelCase consequential UIA names and requires strict boolean originVerified", () => {
  for (const name of ["delete_account", "btn_send", "allow_access", "DeleteAccount", "ConfirmPayment"]) {
    const res = classifyRisk({
      action: { type: "click", x: 10, y: 10, label: "Next" },
      uiaTarget: { controlType: "Button", name, originVerified: true },
      windowInfo: { processName: "app.exe", isBrowser: false },
    });
    assert.equal(res.tier, "ask", `expected ask for UIA name ${name}`);
    assert.ok(res.reasons.includes("consequential-uia-target"));
  }

  for (const truthy of ["true", 1, {}, []]) {
    const res = classifyRisk({
      action: { type: "click", x: 10, y: 10 },
      uiaTarget: { controlType: "Button", name: "Next", originVerified: truthy },
      windowInfo: { processName: "chrome.exe", isBrowser: true },
    });
    assert.equal(res.tier, "ask", `expected ask for non-boolean originVerified=${JSON.stringify(truthy)}`);
    assert.ok(res.reasons.includes("unverified-browser-origin"));
  }
});

test("ipc-guard rejects remote file:// hosts and URL userinfo", () => {
  const guard = createIpcGuard({
    allowedSenders: new Set([1]),
    allowedOrigins: new Set(["file://", "spider://companion"]),
    channels: {
      ping: { validate: () => ({ ok: true }) },
    },
  });

  assert.equal(
    guard.assertMessage({
      senderId: 1,
      frameUrl: "file:///C:/app/index.html",
      isMainFrame: true,
      channel: "ping",
      payload: {},
    }).ok,
    true,
  );

  assert.equal(
    guard.assertMessage({
      senderId: 1,
      frameUrl: "file://attacker.example/share/evil.html",
      isMainFrame: true,
      channel: "ping",
      payload: {},
    }).ok,
    false,
  );

  assert.equal(
    guard.assertMessage({
      senderId: 1,
      frameUrl: "spider://user:pass@companion/index.html",
      isMainFrame: true,
      channel: "ping",
      payload: {},
    }).ok,
    false,
  );

  assert.equal(
    guard.assertMessage({
      senderId: 1,
      frameUrl: "spider://admin@companion/index.html",
      isMainFrame: true,
      channel: "ping",
      payload: {},
    }).ok,
    false,
  );
});

test("redactSensitive redacts JSON-quoted secrets and handles unclosed/repeated PEM headers linearly", () => {
  const jsonSecrets = JSON.stringify({
    password: "json-password-123",
    api_key: "json-apikey-456",
    token: "json-token-789",
    secret: "json-secret-000",
    apiKey: "json-camel-apikey",
  });
  const redactedJson = redactSensitive(jsonSecrets);
  for (const leak of [
    "json-password-123",
    "json-apikey-456",
    "json-token-789",
    "json-secret-000",
    "json-camel-apikey",
  ]) {
    assert.equal(redactedJson.includes(leak), false, `expected JSON secret redacted: ${leak}`);
  }

  const unclosedPem = `-----BEGIN PRIVATE KEY-----\n${"A".repeat(20000)}`;
  const start = performance.now();
  const redactedPem = redactSensitive(unclosedPem);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 200, `expected linear PEM scan, got ${elapsed}ms`);
  assert.equal(redactedPem.includes("AAAAA"), false);

  const repeatedHeaders = "-----BEGIN PRIVATE KEY-----".repeat(500);
  const start2 = performance.now();
  const redactedRepeated = redactSensitive(repeatedHeaders);
  const elapsed2 = performance.now() - start2;
  assert.ok(elapsed2 < 200, `expected linear repeated PEM scan, got ${elapsed2}ms`);
  assert.ok(redactedRepeated.includes("[REDACTED_PRIVATE_KEY]"));
});

test("createAuditLog redacts Error, URL, Map, Set, sensitive keys, and preserves shared non-circular refs", () => {
  const audit = createAuditLog();
  const shared = { tag: "shared-ok" };
  const err = new Error("failed with token=supersecretval");
  const url = new URL("https://example.com/?api_key=urlsecret123&ok=1");
  const map = new Map([
    ["password", "mapsecret"],
    ["note", "sk-1234567890abcdefghijklmnop"],
  ]);
  const set = new Set(["ghp_1234567890abcdefghijklmno"]);

  const cyclic = { name: "root" };
  cyclic.self = cyclic;

  const entry = audit.record({
    err,
    url,
    map,
    set,
    password: "plaintext-password",
    apiKey: "plaintext-apikey",
    authorization: "CustomSecretHeader",
    cookie: "session=abc123",
    credential: "cred-val",
    a: shared,
    b: shared,
    cyclic,
  });

  const dump = JSON.stringify(entry);
  for (const leak of [
    "supersecretval",
    "urlsecret123",
    "mapsecret",
    "sk-1234567890abcdefghijklmnop",
    "ghp_1234567890abcdefghijklmno",
    "plaintext-password",
    "plaintext-apikey",
    "CustomSecretHeader",
    "session=abc123",
    "cred-val",
  ]) {
    assert.equal(dump.includes(leak), false, `expected audit log redaction for: ${leak}`);
  }
  assert.deepEqual(entry.a, { tag: "shared-ok" });
  assert.deepEqual(entry.b, { tag: "shared-ok" });
  assert.equal(entry.cyclic.self, "[Circular]");
});

test("cancellation recordExecutionStopped guards against NaN and Infinity timestamps", () => {
  const c = createCancellation({ clock: () => 100 });
  c.triggerEmergency("test", 100);
  assert.equal(c.recordExecutionStopped(Number.NaN), null);
  assert.equal(c.recordExecutionStopped(Number.POSITIVE_INFINITY), null);
  assert.equal(c.lastAbortLatencyMs(), null);
  assert.equal(c.recordExecutionStopped(135), 35);
  assert.equal(c.lastAbortLatencyMs(), 35);
});

test("supervisor denies missing processName, ignores req.now, validates open_app target, fails closed on throwing hooks, and supports user activity / releaseHold", async () => {
  let currentNow = 5000;
  let releasedCtx = null;
  const sup = createSupervisor({
    hasUi: true,
    now: () => currentNow,
    onHoldRelease: async ctx => {
      releasedCtx = ctx;
    },
  });

  // Missing processName on window-targeted mutation when allowedApps !== "*"
  const missingProc = sup.evaluate(
    makeCtx({ deadline: 10_000, scope: { allowedApps: ["notepad.exe"], allowedActions: ["click"], allowedDataDomains: ["screen"] } }),
    {
      action: { type: "click", x: 10, y: 10 },
      uiaTarget: { controlType: "Button", name: "Bold" },
      windowInfo: {},
    },
  );
  assert.equal(missingProc.decision, "deny");
  assert.ok(["app-out-of-scope", "missing-process-name"].includes(missingProc.reason));

  // req.now: 0 must NOT bypass expired deadline
  currentNow = 20_000;
  const expiredBypass = sup.evaluate(makeCtx({ deadline: 10_000 }), {
    now: 0,
    action: { type: "speak", text: "hi" },
  });
  assert.equal(expiredBypass.decision, "deny");
  assert.equal(expiredBypass.reason, "expired-deadline");

  // open_app validates action.target, not currently focused window
  currentNow = 5000;
  const openAllowedFromChrome = sup.evaluate(
    makeCtx({ deadline: 10_000, scope: { allowedApps: ["notepad.exe"], allowedActions: ["open_app"], allowedDataDomains: ["screen"] } }),
    {
      action: { type: "open_app", target: "notepad.exe" },
      uiaTarget: null,
      windowInfo: { processName: "chrome.exe" },
      allowlistedApps: ["notepad.exe"],
    },
  );
  assert.equal(openAllowedFromChrome.decision, "allow");

  const openDisallowedFromNotepad = sup.evaluate(
    makeCtx({ deadline: 10_000, scope: { allowedApps: ["notepad.exe"], allowedActions: ["open_app"], allowedDataDomains: ["screen"] } }),
    {
      action: { type: "open_app", target: "chrome.exe" },
      uiaTarget: null,
      windowInfo: { processName: "notepad.exe" },
    },
  );
  assert.equal(openDisallowedFromNotepad.decision, "deny");
  assert.equal(openDisallowedFromNotepad.reason, "app-out-of-scope");

  // pauseForUserActivity / resumeAfterUserActivity / isUserActive / releaseHold
  assert.equal(sup.isUserActive(), false);
  sup.pauseForUserActivity();
  assert.equal(sup.isUserActive(), true);
  const paused = sup.evaluate(makeCtx({ deadline: 10_000 }), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Bold" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(paused.decision, "deny");
  assert.equal(paused.reason, "user-active");
  sup.resumeAfterUserActivity();
  assert.equal(sup.isUserActive(), false);
  const resumed = sup.evaluate(makeCtx({ deadline: 10_000 }), {
    action: { type: "click", x: 10, y: 10 },
    uiaTarget: { controlType: "Button", name: "Bold" },
    windowInfo: { processName: "notepad.exe" },
  });
  assert.equal(resumed.decision, "allow");

  const ctx = makeCtx({ deadline: 10_000 });
  await sup.releaseHold(ctx);
  assert.equal(releasedCtx, ctx);

  // Throwing isQuarantined and getPermissionVersion must fail closed
  const throwingQ = createSupervisor({
    now: () => 5000,
    isQuarantined: () => {
      throw new Error("boom");
    },
  });
  assert.equal(throwingQ.evaluate(ctx, { action: { type: "speak", text: "hi" } }).decision, "deny");

  const throwingV = createSupervisor({
    now: () => 5000,
    getPermissionVersion: () => {
      throw new Error("boom");
    },
  });
  assert.equal(throwingV.evaluate(ctx, { action: { type: "speak", text: "hi" } }).decision, "deny");
});
