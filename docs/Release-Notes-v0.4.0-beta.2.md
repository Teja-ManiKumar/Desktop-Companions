# Desktop Companions `v0.4.0-beta.2` (Public Beta)

Supersedes `v0.4.0-beta.1` with fixes for every Important finding from the independent security, architecture, and integration audit, plus deterministic boundary guardrails, randomized state-machine invariant tests, and original IP-clean social preview media.

**Classic mode remains the default** — no AI model, Python runtime, API key, account, microphone, or screen capture is required.

## What Changed Since `v0.4.0-beta.1`
- **Hardened `control-service.mjs` safety contract:** `isElevated` + `isBrowser` passed to `classifyRisk()`, hardcoded fake `uiaTarget: { originVerified: true }` removed (fails closed with `unverified-target`), active `typeText()` promises awaited during `emergencyStop()`.
- **Real revocation, quarantine & quit cleanup:** `runtimeHost` forwards `onRevokeControl` to `controlService.emergencyStop()`, `controlService` quarantine mirrors to `safetySupervisor` and Settings UI, explicit user re-enable clears emergency stop, and `before-quit` calls `controlService.emergencyStop()`.
- **Win32 wrap-safe ticks & Unicode release:** Pending Unicode keydowns are tracked for emergency release and `GetTickCount()` window math handles 32-bit wraparound.
- **Single-source preset management & persistence:** `settings:apply-preset` delegates to `manager.applyPreset()` (preventing leaked permissions when narrowing presets), capability toggles & revocations persist to `capability-profiles.json`, newly downloaded characters appear in Settings immediately, and Ollama `qwen3:0.6b` availability is detected only when Settings opens (zero Classic startup network calls).
- **Platform honesty & Classic laziness:** `computer-control` is restricted to `platforms: ["win32"]`; viewing empty **Memory** / **Goals & Timers** tabs no longer creates SQLite files or starts `goalsTimer`.
- **Prompt-injection & Electron defense-in-depth:** Case-insensitive `</UNTRUSTED_NOTES>` escaping, `windowsHide: true` on UIA `listWindows()`, `will-redirect` prevention on all 3 windows, `base-uri 'none'; form-action 'none'` in `overlay.html`.
- **Guardrails & property invariants:** Added `test/architecture-guardrails.test.mjs` (8 static rules) and `test/formal-invariants.test.mjs` (1,200 randomized state-machine transitions).
- **Original social preview & README media:** Replaced third-party EVE showcase imagery with original project branding and Capability Settings UI screenshots.

## Verification Summary
- **`npm test`:** **`292` total · `263` pass · `0` fail · `29` skipped** (optional GLBs never counted as passed)
- **Local GLB tests (`COMPANIONS_MODELS_DIR`):** **`18/18` pass** (`bal-ganesh`, `eve`, `muse`, `grok`, `model-library`)
- **Formal & static guardrails:** `1,200` randomized transitions pass; `8/8` architecture rules pass; `0` suppressions across `138` files
- **Emergency stop (integrated):** `1.92 ms` (held `VK_SHIFT` released)
- **Windows 11 Notepad Unicode typing:** `34/34` exact chars (`a3d728f`)
- **30-min headless life-worker soak (`1`/`3`/`5` companions):** `0.105–0.127%` avg 1-core CPU, `0` timer leaks
- **Full rendered `Companions.exe` (4 processes):** `447–459 MB` WS, `253–268 MB` Private, `~29.9%` 1-core CPU

## Known Beta Limitations
- **Platform scope:** `Win32 SendInput`, Windows UI Automation, Windows Native OCR, and Windows SAPI TTS are **Windows-only** and live-verified on Windows 11 `x64` only. macOS/Linux CI validates build, packaging, and Classic startup smoke tests (`smoke.mjs`) only.
- **Human microphone testing pending** (Indian English, Telugu, mixed commands, room noise, verbal barge-in).
- **Externally blocked / unverified:** physical multi-monitor negative coordinates, live BYOK cloud sessions, external `MEG` CLI, and 8 optional downloadable GLBs.
- **Unsigned Windows binary** (SmartScreen warning expected); macOS builds are ad-hoc signed and unnotarized.
- **Licensing:** Original code remains `UNLICENSED` (all rights reserved); `piper-tts` (`1.4.2`) is `GPL-3.0-or-later` and is **not bundled**. Third-party downloadable GLBs are **not bundled** in release archives.
