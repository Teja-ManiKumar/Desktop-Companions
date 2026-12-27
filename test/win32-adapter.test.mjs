import assert from "node:assert/strict";
import { test } from "node:test";
import { createWin32InputAdapter } from "../app/agent/actions/platform/win32.mjs";

function makeFakeBackend() {
  const sent = [];
  let cursor = { x: 100, y: 100 };
  let fg = { hwnd: 10, pid: 1234, processName: "notepad.exe", title: "test.txt - Notepad", elevated: false };
  return {
    sent,
    setCursor(x, y) { cursor = { x, y }; },
    setForeground(next) { fg = next; },
    backend: {
      sendInputs(events) { sent.push(...events); return events.length; },
      getCursorPos: () => ({ ...cursor }),
      setCursorPos: (x, y) => { cursor = { x, y }; return true; },
      getForegroundWindowInfo: () => ({ ...fg }),
      getLastInputTick: () => 0,
      getCurrentTick: () => 1000,
    },
  };
}

test("win32 adapter revalidates target hwnd/pid/processName and blocks elevated targets before injecting input", async () => {
  const fake = makeFakeBackend();
  const adapter = createWin32InputAdapter({ platform: "win32", backend: fake.backend });

  // Target mismatch blocks input
  const mismatch = await adapter.typeText("hello", {
    expectedTarget: { hwnd: 99, pid: 1234, processName: "notepad.exe" },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, "target-mismatch");
  assert.equal(fake.sent.length, 0);

  // Elevated (UIPI) target blocks input
  fake.setForeground({ hwnd: 10, pid: 1234, processName: "notepad.exe", elevated: true });
  const elevated = await adapter.typeText("hello", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
  });
  assert.equal(elevated.ok, false);
  assert.equal(elevated.reason, "elevated-target-blocked");
  assert.equal(fake.sent.length, 0);
});

test("win32 adapter cancels queued input, releases held keys/buttons, and records stopped only after OS release", async () => {
  const fake = makeFakeBackend();
  const events = [];
  const adapter = createWin32InputAdapter({
    platform: "win32",
    backend: {
      ...fake.backend,
      sendInputs(batch) {
        events.push(...batch.map(e => `${e.kind}:${e.code}:${e.up ? "up" : "down"}`));
        return fake.backend.sendInputs(batch);
      },
    },
  });

  // Simulate held modifier & mouse button
  adapter.trackKeyDown(0x11); // VK_CONTROL
  adapter.trackButtonDown("left");

  const ac = new AbortController();
  ac.abort();

  let stoppedCalledAt = -1;
  const res = await adapter.typeText("secret", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
    signal: ac.signal,
    onExecutionStopped: () => { stoppedCalledAt = events.length; },
  });

  assert.equal(res.ok, false);
  assert.equal(res.reason, "cancelled");
  // No text typed!
  assert.equal(events.some(e => e.startsWith("unicode:")), false);
  // Held Ctrl and left mouse button were released BEFORE onExecutionStopped fired!
  assert.deepEqual(events, ["key:17:up", "mouse:left:up"]);
  assert.equal(stoppedCalledAt, 2);
});

test("win32 adapter detects physical user mouse movement and yields immediately", async () => {
  const fake = makeFakeBackend();
  const adapter = createWin32InputAdapter({ platform: "win32", backend: fake.backend });

  // Move cursor to expected agent location first
  adapter.recordAgentCursor(100, 100);
  // Physical user grabs the mouse and moves it 80 px away
  fake.setCursor(180, 100);

  const res = await adapter.typeText("abc", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "physical-user-override");
  assert.equal(fake.sent.length, 0);
});

test("win32 adapter fails cleanly on non-win32 platforms without loading koffi", async () => {
  const adapter = createWin32InputAdapter({ platform: "linux" });
  const res = await adapter.typeText("hi", { expectedTarget: { hwnd: "1", pid: 1, processName: "notepad.exe" } });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "unsupported-platform");
});

test("win32 security regressions: rejects partial expectedTarget, fails closed on partial SendInput release, releases held inputs on mismatch, and detects physical input tick", async () => {
  // #2: Partial/empty expectedTarget MUST fail closed
  const fakePartial = makeFakeBackend();
  const aPartial = createWin32InputAdapter({ platform: "win32", backend: fakePartial.backend });
  assert.equal((await aPartial.typeText("x", { expectedTarget: {} })).reason, "invalid-target");
  assert.equal((await aPartial.typeText("x", { expectedTarget: { processName: "notepad.exe" } })).reason, "invalid-target");
  assert.equal(fakePartial.sent.length, 0);

  // #3: Partial SendInput release MUST NOT clear held keys or fire onExecutionStopped
  const fakeFail = makeFakeBackend();
  let stoppedCalled = false;
  const aFail = createWin32InputAdapter({
    platform: "win32",
    backend: { ...fakeFail.backend, sendInputs: () => 0 },
  });
  aFail.trackKeyDown(0x11);
  const ac = new AbortController();
  ac.abort();
  const failRes = await aFail.typeText("x", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
    signal: ac.signal,
    onExecutionStopped: () => { stoppedCalled = true; },
  });
  assert.equal(failRes.releaseFailed, true);
  assert.equal(stoppedCalled, false);

  // #4: Target mismatch MUST release held inputs
  const fakeMis = makeFakeBackend();
  const aMis = createWin32InputAdapter({ platform: "win32", backend: fakeMis.backend });
  aMis.trackKeyDown(0x10);
  const misRes = await aMis.typeText("x", {
    expectedTarget: { hwnd: 99, pid: 1234, processName: "notepad.exe" },
  });
  assert.equal(misRes.reason, "target-mismatch");
  assert.equal(fakeMis.sent.length, 1);
  assert.equal(fakeMis.sent[0].up, true);

  // #5: Physical keyboard/input tick change during typing triggers physical-user-override
  const fakeKb = makeFakeBackend();
  let lastTick = 100;
  let nowTick = 100;
  const aKb = createWin32InputAdapter({
    platform: "win32",
    backend: {
      ...fakeKb.backend,
      getLastInputTick: () => lastTick,
      getCurrentTick: () => nowTick,
      sendInputs(batch) {
        fakeKb.sent.push(...batch);
        // Simulate physical user pressing a key after char 0
        lastTick = 200;
        nowTick = 205;
        return batch.length;
      },
    },
  });
  const kbRes = await aKb.typeText("ABCD", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
  });
  assert.equal(kbRes.ok, false);
  assert.equal(kbRes.reason, "physical-user-override");
  assert.equal(kbRes.charsTyped, 1);

  // Control characters and oversized text rejected cleanly before SendInput
  const fakeCtrl = makeFakeBackend();
  const aCtrl = createWin32InputAdapter({ platform: "win32", backend: fakeCtrl.backend });
  assert.equal((await aCtrl.typeText("bad\u0007bell", { expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" } })).reason, "invalid-control-char");
  assert.equal((await aCtrl.typeText("a".repeat(5000), { expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" } })).reason, "text-too-long");
  assert.equal(fakeCtrl.sent.length, 0);
});

test("win32 regression: releaseAllInputs during Unicode keydown/keyup sleep emits keyup, and 32-bit GetTickCount wrap stays accurate", async () => {
  // (a) heldUnicode release mid-character during sleep
  const midSent = [];
  let releaseResult = null;
  let midAdapter;
  midAdapter = createWin32InputAdapter({
    platform: "win32",
    backend: {
      sendInputs(batch) {
        midSent.push(...batch);
        if (batch[0]?.kind === "unicode" && !batch[0].up && !releaseResult) {
          setTimeout(() => {
            void midAdapter.releaseAllInputs().then(r => { releaseResult = r; });
          }, 1);
        }
        return batch.length;
      },
      getCursorPos: () => ({ x: 100, y: 100 }),
      setCursorPos: () => true,
      getForegroundWindowInfo: () => ({ hwnd: 10, pid: 1234, processName: "notepad.exe", title: "test.txt", elevated: false }),
      getLastInputTick: () => 1000,
      getCurrentTick: () => 1000,
    },
  });
  await midAdapter.typeText("A", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
    chunkDelayMs: 40,
  });
  assert.ok(releaseResult, "Expected releaseAllInputs to run mid-character");
  assert.equal(releaseResult.released, 1, "releaseAllInputs must emit keyup for in-flight Unicode keydown");
  assert.equal(releaseResult.complete, true);

  // (b) 32-bit GetTickCount() wraparound (0xfffffff0 -> 0x00000005 = 21 ms elapsed, NOT a physical override)
  let wrapTick = 0xfffffff0;
  let wrapLastInput = 0xfffffff0;
  const wrapAdapter = createWin32InputAdapter({
    platform: "win32",
    backend: {
      sendInputs(batch) {
        if (batch[0]?.kind === "unicode" && !batch[0].up) {
          wrapLastInput = 0x00000005;
          wrapTick = 0x00000005;
        }
        return batch.length;
      },
      getCursorPos: () => ({ x: 100, y: 100 }),
      setCursorPos: () => true,
      getForegroundWindowInfo: () => ({ hwnd: 10, pid: 1234, processName: "notepad.exe", title: "test.txt", elevated: false }),
      getLastInputTick: () => wrapLastInput,
      getCurrentTick: () => wrapTick,
    },
  });
  const wrapRes = await wrapAdapter.typeText("AB", {
    expectedTarget: { hwnd: 10, pid: 1234, processName: "notepad.exe" },
    chunkDelayMs: 0,
  });
  assert.equal(wrapRes.ok, true, `Expected wraparound typing to succeed, got: ${wrapRes.reason}`);
  assert.equal(wrapRes.charsTyped, 2);
});
