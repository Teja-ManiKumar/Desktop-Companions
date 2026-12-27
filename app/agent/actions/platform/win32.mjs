const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;

const DEFAULT_CURSOR_DRIFT_PX = 16;

async function createKoffiWin32Backend() {
  const koffi = (await import("koffi")).default;
  const user32 = koffi.load("user32.dll");
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");

  const POINT = koffi.struct("DC_POINT", { x: "long", y: "long" });
  const MOUSEINPUT = koffi.struct("DC_MOUSEINPUT", {
    dx: "long",
    dy: "long",
    mouseData: "uint32",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uintptr_t",
  });
  const KEYBDINPUT = koffi.struct("DC_KEYBDINPUT", {
    wVk: "uint16",
    wScan: "uint16",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uintptr_t",
  });
  const HARDWAREINPUT = koffi.struct("DC_HARDWAREINPUT", {
    uMsg: "uint32",
    wParamL: "uint16",
    wParamH: "uint16",
  });
  const INPUT_UNION = koffi.union("DC_INPUT_UNION", {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT,
  });
  const INPUT = koffi.struct("DC_INPUT", {
    type: "uint32",
    u: INPUT_UNION,
  });
  const TOKEN_ELEVATION = koffi.struct("DC_TOKEN_ELEVATION", {
    TokenIsElevated: "uint32",
  });

  const LASTINPUTINFO = koffi.struct("DC_LASTINPUTINFO", {
    cbSize: "uint32",
    dwTime: "uint32",
  });
  const TOKEN_MANDATORY_LABEL = koffi.struct("DC_TOKEN_MANDATORY_LABEL", {
    Sid: "void *",
    Attributes: "uint32",
  });

  const SendInput = user32.func("uint32 __stdcall SendInput(uint32 cInputs, _In_ DC_INPUT *pInputs, int cbSize)");
  const GetCursorPos = user32.func("bool __stdcall GetCursorPos(_Out_ DC_POINT *lpPoint)");
  const SetCursorPos = user32.func("bool __stdcall SetCursorPos(int X, int Y)");
  const GetForegroundWindow = user32.func("void * __stdcall GetForegroundWindow()");
  const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)");
  const GetWindowTextW = user32.func("int __stdcall GetWindowTextW(void *hWnd, _Out_ uint16 *lpString, int nMaxCount)");
  const GetLastInputInfo = user32.func("bool __stdcall GetLastInputInfo(_Inout_ DC_LASTINPUTINFO *plii)");
  const OpenProcess = kernel32.func("void * __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)");
  const CloseHandle = kernel32.func("bool __stdcall CloseHandle(void *hObject)");
  const QueryFullProcessImageNameW = kernel32.func("bool __stdcall QueryFullProcessImageNameW(void *hProcess, uint32 dwFlags, _Out_ uint16 *lpExeName, _Inout_ uint32 *lpdwSize)");
  const OpenProcessToken = advapi32.func("bool __stdcall OpenProcessToken(void *ProcessHandle, uint32 DesiredAccess, _Out_ void **TokenHandle)");
  const GetTokenInformation = advapi32.func("bool __stdcall GetTokenInformation(void *TokenHandle, int TokenInformationClass, _Out_ DC_TOKEN_ELEVATION *TokenInformation, uint32 TokenInformationLength, _Out_ uint32 *ReturnLength)");
  const GetTokenIntegrityRaw = advapi32.func("bool __stdcall GetTokenInformation(void *TokenHandle, int TokenInformationClass, _Out_ uint8 *TokenInformation, uint32 TokenInformationLength, _Out_ uint32 *ReturnLength)");
  const GetSidSubAuthorityCount = advapi32.func("uint8 * __stdcall GetSidSubAuthorityCount(void *pSid)");
  const GetSidSubAuthority = advapi32.func("uint32 * __stdcall GetSidSubAuthority(void *pSid, uint32 nSubAuthority)");
  const GetTickCount = kernel32.func("uint32 __stdcall GetTickCount()");

  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const TOKEN_QUERY = 0x0008;
  const TokenElevation = 20;
  const TokenIntegrityLevel = 25;
  const SECURITY_MANDATORY_MEDIUM_RID = 0x2000;
  const sizeofInput = koffi.sizeof(INPUT);
  const sizeofLii = koffi.sizeof(LASTINPUTINFO);

  function readUtf16(buf, len) {
    return Buffer.from(buf.buffer, buf.byteOffset, len * 2).toString("utf16le");
  }

  function toNativeInput(ev) {
    if (ev.kind === "unicode") {
      return {
        type: INPUT_KEYBOARD,
        u: { ki: { wVk: 0, wScan: ev.code, dwFlags: KEYEVENTF_UNICODE | (ev.up ? KEYEVENTF_KEYUP : 0), time: 0, dwExtraInfo: 0 } },
      };
    }
    if (ev.kind === "key") {
      return {
        type: INPUT_KEYBOARD,
        u: { ki: { wVk: ev.code, wScan: 0, dwFlags: ev.up ? KEYEVENTF_KEYUP : 0, time: 0, dwExtraInfo: 0 } },
      };
    }
    if (ev.kind === "mouse") {
      let flags = 0;
      if (ev.code === "left") flags = ev.up ? MOUSEEVENTF_LEFTUP : MOUSEEVENTF_LEFTDOWN;
      else if (ev.code === "right") flags = ev.up ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_RIGHTDOWN;
      else if (ev.code === "middle") flags = ev.up ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_MIDDLEDOWN;
      else throw new Error(`Unsupported mouse button: ${String(ev.code)}`);
      return {
        type: INPUT_MOUSE,
        u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
      };
    }
    throw new Error(`Unsupported input event kind: ${ev.kind}`);
  }

  return {
    sendInputs(events) {
      if (!events.length) return 0;
      const native = events.map(toNativeInput);
      return SendInput(native.length, native, sizeofInput);
    },
    getCursorPos() {
      const pt = { x: 0, y: 0 };
      if (!GetCursorPos(pt)) return null;
      return pt;
    },
    setCursorPos(x, y) {
      return SetCursorPos(Math.round(x), Math.round(y));
    },
    getForegroundWindowInfo() {
      const hwnd = GetForegroundWindow();
      if (!hwnd) return null;
      const pidOut = [0];
      GetWindowThreadProcessId(hwnd, pidOut);
      const pid = pidOut[0];
      const titleBuf = new Uint16Array(512);
      const titleLen = GetWindowTextW(hwnd, titleBuf, titleBuf.length);
      const title = titleLen > 0 ? readUtf16(titleBuf, titleLen) : "";

      let processName = "";
      // Security #1: fail closed — assume elevated/higher integrity until token inspection proves otherwise.
      let elevated = true;
      const hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (hProc) {
        try {
          const pathBuf = new Uint16Array(512);
          const sizeOut = [pathBuf.length];
          if (QueryFullProcessImageNameW(hProc, 0, pathBuf, sizeOut)) {
            const fullPath = readUtf16(pathBuf, sizeOut[0]);
            processName = fullPath.split(/[\\/]/).pop().toLowerCase();
          }
          const tokenOut = [null];
          if (OpenProcessToken(hProc, TOKEN_QUERY, tokenOut) && tokenOut[0]) {
            try {
              const elev = { TokenIsElevated: 1 };
              const retLen = [0];
              const gotElev = GetTokenInformation(tokenOut[0], TokenElevation, elev, koffi.sizeof(TOKEN_ELEVATION), retLen);
              let integrityOk = false;
              const ilBuf = new Uint8Array(256);
              const ilLen = [0];
              if (GetTokenIntegrityRaw(tokenOut[0], TokenIntegrityLevel, ilBuf, ilBuf.length, ilLen)) {
                try {
                  const tml = koffi.decode(ilBuf, TOKEN_MANDATORY_LABEL);
                  if (tml?.Sid) {
                    const countPtr = GetSidSubAuthorityCount(tml.Sid);
                    const subCount = countPtr ? koffi.decode(countPtr, "uint8") : 0;
                    if (subCount > 0) {
                      const ridPtr = GetSidSubAuthority(tml.Sid, subCount - 1);
                      const rid = ridPtr ? koffi.decode(ridPtr, "uint32") : Infinity;
                      integrityOk = rid <= SECURITY_MANDATORY_MEDIUM_RID;
                    }
                  }
                } catch {
                  integrityOk = false;
                }
              }
              elevated = !(gotElev && elev.TokenIsElevated === 0 && integrityOk);
            } finally {
              CloseHandle(tokenOut[0]);
            }
          }
        } finally {
          CloseHandle(hProc);
        }
      }
      return { hwnd: String(koffi.address(hwnd)), pid, processName, title, elevated };
    },
    getLastInputTick() {
      const lii = { cbSize: sizeofLii, dwTime: 0 };
      if (!GetLastInputInfo(lii)) return null;
      return lii.dwTime;
    },
    getCurrentTick: () => GetTickCount(),
  };
}

function isValidExpectedTarget(expected) {
  if (!expected || typeof expected !== "object") return false;
  const hasHwnd = (typeof expected.hwnd === "string" && expected.hwnd.length > 0) ||
    (typeof expected.hwnd === "number" && Number.isFinite(expected.hwnd) && expected.hwnd > 0);
  const hasPid = typeof expected.pid === "number" && Number.isInteger(expected.pid) && expected.pid > 0;
  const hasProc = typeof expected.processName === "string" && expected.processName.trim().length > 0;
  return hasHwnd && hasPid && hasProc;
}

function targetMatches(expected, actual) {
  if (!isValidExpectedTarget(expected) || !actual) return false;
  if (String(expected.hwnd) !== String(actual.hwnd)) return false;
  if (expected.pid !== actual.pid) return false;
  return String(actual.processName || "").toLowerCase() === String(expected.processName).trim().toLowerCase();
}

/**
 * Restricted, fail-closed Win32 input adapter with mandatory full target binding,
 * UIPI elevation + integrity-level refusal, confirmed held-key/button release,
 * physical cursor + input-tick override, and post-release stop confirmation.
 */
export function createWin32InputAdapter({
  platform = process.platform,
  backend = null,
  cursorDriftThresholdPx = DEFAULT_CURSOR_DRIFT_PX,
} = {}) {
  let resolvedBackend = backend;
  const heldKeys = new Set();
  const heldButtons = new Set();
  const heldUnicode = new Set();
  let lastAgentCursor = null;
  let lastObservedInputTick = null;
  let lastAgentInjectStart = null;
  let lastAgentInjectEnd = null;

  async function ensureBackend() {
    if (platform !== "win32") return null;
    if (!resolvedBackend) {
      resolvedBackend = await createKoffiWin32Backend();
    }
    return resolvedBackend;
  }

  function trackKeyDown(vkCode) { heldKeys.add(vkCode); }
  function trackKeyUp(vkCode) { heldKeys.delete(vkCode); }
  function trackButtonDown(button) { heldButtons.add(button); }
  function trackButtonUp(button) { heldButtons.delete(button); }
  function recordAgentCursor(x, y) { lastAgentCursor = { x, y }; }

  async function releaseAllInputs() {
    const b = await ensureBackend();
    if (!b) return { released: 0, expectedCount: heldKeys.size + heldButtons.size, complete: heldKeys.size + heldButtons.size === 0 };
    const releaseEvents = [];
    for (const vk of heldKeys) {
      releaseEvents.push({ kind: "key", code: vk, up: true });
    }
    for (const btn of heldButtons) {
      releaseEvents.push({ kind: "mouse", code: btn, up: true });
    }
    for (const code of heldUnicode) {
      releaseEvents.push({ kind: "unicode", code, up: true });
    }
    if (releaseEvents.length === 0) {
      return { released: 0, expectedCount: 0, complete: true };
    }
    let released = 0;
    try {
      released = Number(b.sendInputs(releaseEvents)) || 0;
    } catch {
      released = 0;
    }
    // Security #3: only clear confirmed released inputs; never claim stopped on partial/failed release!
    if (released === releaseEvents.length) {
      heldKeys.clear();
      heldButtons.clear();
      heldUnicode.clear();
      return { released, expectedCount: releaseEvents.length, complete: true };
    }
    return { released, expectedCount: releaseEvents.length, complete: false };
  }

  function checkPhysicalOverride(b) {
    if (lastAgentCursor) {
      const cur = b.getCursorPos();
      if (cur && Math.hypot(cur.x - lastAgentCursor.x, cur.y - lastAgentCursor.y) > cursorDriftThresholdPx) {
        return true;
      }
    }
    if (typeof b.getLastInputTick === "function" && lastObservedInputTick !== null) {
      const tick = b.getLastInputTick();
      if (typeof tick === "number" && tick !== lastObservedInputTick) {
        // Ignore input timestamps occurring inside our own SendInput window (wrap-safe 32-bit GetTickCount).
        const nearAgent = lastAgentInjectStart !== null &&
          ((tick - lastAgentInjectStart) >>> 0) <= 45;
        if (!nearAgent) return true;
      }
    }
    return false;
  }

  async function abortSafely(reason, onExecutionStopped, extra = {}) {
    const release = await releaseAllInputs();
    lastAgentCursor = null;
    lastObservedInputTick = null;
    lastAgentInjectStart = null;
    lastAgentInjectEnd = null;
    if (release.complete && typeof onExecutionStopped === "function") {
      onExecutionStopped();
    }
    return {
      ok: false,
      reason,
      releasedInputs: release.released,
      ...(release.complete ? {} : { releaseFailed: true }),
      ...extra,
    };
  }

  async function validateBeforeInject(b, expectedTarget, signal, onExecutionStopped) {
    if (!isValidExpectedTarget(expectedTarget)) {
      return abortSafely("invalid-target", onExecutionStopped);
    }
    if (signal?.aborted) {
      return abortSafely("cancelled", onExecutionStopped);
    }
    if (checkPhysicalOverride(b)) {
      return abortSafely("physical-user-override", onExecutionStopped);
    }
    const fg = b.getForegroundWindowInfo();
    if (!fg) {
      return abortSafely("no-foreground-window", onExecutionStopped);
    }
    if (fg.elevated) {
      return abortSafely("elevated-target-blocked", onExecutionStopped);
    }
    if (!targetMatches(expectedTarget, fg)) {
      return abortSafely("target-mismatch", onExecutionStopped, { actual: fg });
    }
    return { ok: true, foreground: fg };
  }

  async function typeText(text, { expectedTarget, signal, onExecutionStopped, chunkDelayMs = 0 } = {}) {
    if (platform !== "win32") return { ok: false, reason: "unsupported-platform" };
    const b = await ensureBackend();
    if (!b) return { ok: false, reason: "backend-unavailable" };
    if (typeof text !== "string") return { ok: false, reason: "invalid-text" };
    if (text.length > 4096) return { ok: false, reason: "text-too-long" };
    // Reject ASCII control chars except newline/tab where explicitly appropriate
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
      return { ok: false, reason: "invalid-control-char" };
    }

    // Capture baseline cursor/input tick on entry if caller did not explicitly record it
    if (!lastAgentCursor) {
      const cur = b.getCursorPos();
      if (cur) lastAgentCursor = { x: cur.x, y: cur.y };
    }
    if (typeof b.getLastInputTick === "function") {
      const t = b.getLastInputTick();
      if (typeof t === "number") lastObservedInputTick = t;
    }

    const pre = await validateBeforeInject(b, expectedTarget, signal, onExecutionStopped);
    if (!pre.ok) return pre;

    let typed = 0;
    for (let i = 0; i < text.length; i++) {
      const check = await validateBeforeInject(b, expectedTarget, signal, onExecutionStopped);
      if (!check.ok) {
        return { ...check, charsTyped: typed };
      }
      const code = text.charCodeAt(i);
      const injectStart = typeof b.getCurrentTick === "function" ? b.getCurrentTick() : null;
      if (injectStart !== null) {
        lastAgentInjectStart = injectStart;
        lastAgentInjectEnd = injectStart;
      }
      // Send keydown and keyup separately so Windows 11 XAML/RichEdit apps don't drop or repeat rapid Unicode pairs.
      const sentDown = b.sendInputs([{ kind: "unicode", code, up: false }]);
      if (sentDown !== 1) {
        return abortSafely("send-input-failed", onExecutionStopped, { charsTyped: typed });
      }
      heldUnicode.add(code);
      if (chunkDelayMs > 0) {
        await new Promise(r => setTimeout(r, Math.max(2, Math.floor(chunkDelayMs / 2))));
      }
      const sentUp = b.sendInputs([{ kind: "unicode", code, up: true }]);
      if (sentUp !== 1) {
        return abortSafely("send-input-failed", onExecutionStopped, { charsTyped: typed });
      }
      heldUnicode.delete(code);
      const injectEnd = typeof b.getCurrentTick === "function" ? b.getCurrentTick() : injectStart;
      if (injectStart !== null && injectEnd !== null) {
        lastAgentInjectEnd = injectEnd;
        if (typeof b.getLastInputTick === "function") {
          const postTick = b.getLastInputTick();
          // Only advance baseline if input tick stays within the 45 ms wrap-safe SendInput quantum.
          if (typeof postTick === "number" && ((postTick - injectStart) >>> 0) <= 45) {
            lastObservedInputTick = postTick;
          }
        }
      }
      typed += 1;
      if (chunkDelayMs > 0) {
        await new Promise(r => setTimeout(r, Math.max(2, Math.ceil(chunkDelayMs / 2))));
      }
    }
    return { ok: true, charsTyped: typed };
  }

  async function getForegroundWindowInfo() {
    if (platform !== "win32") return null;
    const b = await ensureBackend();
    return b ? b.getForegroundWindowInfo() : null;
  }

  return {
    trackKeyDown,
    trackKeyUp,
    trackButtonDown,
    trackButtonUp,
    recordAgentCursor,
    releaseAllInputs,
    typeText,
    getForegroundWindowInfo,
  };
}
