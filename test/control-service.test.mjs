import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRuntimeHost } from "../app/capabilities/runtime-host.mjs";
import { createControlService } from "../app/agent/control-service.mjs";

function makeFakeWin32({ fg, typed }) {
  return {
    getForegroundWindowInfo: async () => fg,
    typeText: async (text, opts) => {
      if (opts.signal?.aborted) return { ok: false, reason: "cancelled", releasedInputs: 0 };
      if (opts.expectedTarget.hwnd !== fg.hwnd || opts.expectedTarget.pid !== fg.pid) {
        return { ok: false, reason: "target-mismatch", releasedInputs: 0 };
      }
      typed.push(text);
      return { ok: true, charsTyped: text.length };
    },
    releaseAllInputs: async () => ({ released: 1, expectedCount: 1, complete: true }),
  };
}

test("control service is disabled by default with empty allowlist and enforces guide/dry-run read-only", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-ctrl-"));
  const host = createRuntimeHost({ userDataDir: dir, platform: "win32" });
  t.after(async () => { await host.dispose(); rmSync(dir, { recursive: true, force: true }); });

  const typed = [];
  const fg = { hwnd: "100", pid: 42, processName: "notepad.exe", title: "test.txt - Notepad", elevated: false };
  const verifiedTarget = { controlType: "Document", name: "Text Editor", originVerified: true };
  const ctrl = createControlService({
    runtimeHost: host,
    platform: "win32",
    hasUi: true,
    inputAdapter: makeFakeWin32({ fg, typed }),
    readWindowText: async () => typed.join(""),
  });

  // Disabled by default, empty allowlist
  assert.equal(ctrl.getStatus("eve").enabled, false);
  assert.deepEqual(ctrl.getAllowedApps(), []);
  assert.equal((await ctrl.runAuthorizedType("eve", { text: "hi", expectedTarget: fg })).reason, "capability-disabled");

  // Enable capability but keep allowlist empty -> still blocked!
  await host.toggleCapability("eve", "computer-control", true, { approvedPermissions: ["computer-control"] });
  assert.equal((await ctrl.runAuthorizedType("eve", { text: "hi", expectedTarget: fg })).reason, "app-not-allowlisted");

  // Explicitly allow notepad.exe, default mode is guide -> read-only!
  ctrl.setAllowedApps(["notepad.exe"]);
  assert.equal(ctrl.getExecutionMode("eve"), "guide");
  assert.equal((await ctrl.runAuthorizedType("eve", { text: "hi", expectedTarget: fg, uiaTarget: verifiedTarget })).reason, "guide-mode-read-only");
  assert.equal(typed.length, 0);

  // Missing uiaTarget MUST NOT be spoofed as originVerified:true — fails closed (ask -> denied by router)!
  ctrl.setExecutionMode("eve", "drive");
  const unverified = await ctrl.runAuthorizedType("eve", { text: "BLOCKED", expectedTarget: fg });
  assert.equal(unverified.ok, false);
  assert.equal(unverified.reason, "unverified-target");
  assert.equal(typed.length, 0);

  // Elevated foreground window MUST be caught by supervisor.evaluate() via isElevated!
  const elevFg = { ...fg, elevated: true };
  const elevCtrl = createControlService({
    runtimeHost: host,
    platform: "win32",
    hasUi: true,
    allowedApps: ["notepad.exe"],
    inputAdapter: makeFakeWin32({ fg: elevFg, typed }),
  });
  elevCtrl.setExecutionMode("eve", "drive");
  const elevRes = await elevCtrl.runAuthorizedType("eve", { text: "BLOCKED", expectedTarget: elevFg, uiaTarget: verifiedTarget });
  assert.equal(elevRes.ok, false);
  assert.equal(elevRes.reason, "uipi-elevated-target");
  assert.equal(typed.length, 0);

  // Browser target without originVerified MUST fail closed via isBrowser!
  const browserFg = { hwnd: "200", pid: 99, processName: "chrome.exe", title: "Example", elevated: false };
  const browserCtrl = createControlService({
    runtimeHost: host,
    platform: "win32",
    hasUi: true,
    allowedApps: ["chrome.exe"],
    inputAdapter: makeFakeWin32({ fg: browserFg, typed }),
  });
  browserCtrl.setExecutionMode("eve", "drive");
  const browserRes = await browserCtrl.runAuthorizedType("eve", {
    text: "BLOCKED",
    expectedTarget: browserFg,
    uiaTarget: { controlType: "Edit", name: "Address bar", originVerified: false },
  });
  assert.equal(browserRes.ok, false);
  assert.equal(browserRes.reason, "unverified-browser-origin");
  assert.equal(typed.length, 0);

  // Drive mode with explicit verified UIA target -> authorized execution + semantic verification!
  const ok = await ctrl.runAuthorizedType("eve", { text: "HELLO_CTRL", expectedTarget: fg, uiaTarget: verifiedTarget });
  assert.equal(ok.ok, true);
  assert.equal(ok.semanticVerified, true);
  assert.equal(ok.readback, "HELLO_CTRL");
  assert.equal(ctrl.activeLeaseOwner(), null);

  // Emergency stop blocks subsequent actions and releases held inputs
  const em = await ctrl.emergencyStop();
  assert.equal(em.ok, true);
  assert.equal((await ctrl.runAuthorizedType("eve", { text: "blocked", expectedTarget: fg, uiaTarget: verifiedTarget })).reason, "emergency-stopped");
});

test("control service quarantines input lease if getForegroundWindowInfo throws unexpectedly", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dc-ctrl-throw-"));
  const host = createRuntimeHost({ userDataDir: dir, platform: "win32" });
  t.after(async () => { await host.dispose(); rmSync(dir, { recursive: true, force: true }); });

  await host.toggleCapability("eve", "computer-control", true, { approvedPermissions: ["computer-control"] });
  const ctrl = createControlService({
    runtimeHost: host,
    platform: "win32",
    allowedApps: ["notepad.exe"],
    inputAdapter: {
      getForegroundWindowInfo: async () => { throw new Error("native-koffi-fault"); },
      typeText: async () => ({ ok: true }),
      releaseAllInputs: async () => ({ released: 0, expectedCount: 0, complete: true }),
    },
  });
  ctrl.setExecutionMode("eve", "drive");
  const res = await ctrl.runAuthorizedType("eve", {
    text: "hi",
    expectedTarget: { hwnd: "1", pid: 42, processName: "notepad.exe" },
  });
  assert.equal(res.ok, false);
  assert.equal(ctrl.activeLeaseOwner()?.quarantined, true);
  assert.equal(ctrl.clearQuarantine("eve").ok, true);
  assert.equal(ctrl.activeLeaseOwner(), null);
});
