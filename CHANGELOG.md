# Changelog

All notable changes to Desktop Companions are documented in this file.

## [v0.4.0-beta.3] — 2026-12-27 (Public Beta — `main`)

Supersedes `v0.4.0-beta.2` (whose `draft` job failed on `npm run starter` due to `docs/media/eve-classic-vs-living.mp4`).

### Fixed
- Removed unreferenced third-party fan-reference media (`docs/media/eve-classic-idle.png`, `eve-classic-vs-living.mp4`, `eve-living-sleep.png`, `eve-living-wave.png`) from `main`, fixing `npm run starter` and ensuring starter/release bundles contain only original project imagery and `bal-ganesh.glb`.

## [v0.4.0-beta.2] — 2026-12-27 (Public Beta on `feat/living-companion` → `main`)

Supersedes the earlier `v0.4.0-beta.1` draft/tag after a full independent security, architecture, and runtime-integration audit.

### Fixed
- **Safety supervisor input contract (`app/agent/control-service.mjs`)**: Fixed `elevated` → `isElevated` mismatch so `classifyRisk()` enforces `uipi-elevated-target`, added `isBrowser` detection, and removed hardcoded fake `uiaTarget: { originVerified: true }` (unverified targets now fail closed with `unverified-target`).
- **Revocation, Emergency Stop & quarantine sync (`runtime-host.mjs`, `companions.mjs`, `settings-controller.mjs`)**: Wired `onRevokeControl` to `controlService.emergencyStop()` (no longer a stub), wired explicit `onClearEmergencyStop` on user re-enable, mirrored external quarantine into `getSnapshot()` and `safetySupervisor`, added `controlService.emergencyStop()` to `before-quit`, and republished Settings UI state after hotkey emergency stop completes.
- **Win32 input abort & wraparound hardening (`win32.mjs`, `control-service.mjs`)**: Tracked pending Unicode keydowns for emergency release, awaited active `typeText()` promises inside `emergencyStop()` before confirming stop, and switched `GetTickCount()` window math to wrap-safe 32-bit unsigned subtraction.
- **Persistence & single-source preset handling (`runtime-host.mjs`, `manager.mjs`, `settings-controller.mjs`)**: Persisted `desiredCapabilities` and permission revocations to `capability-profiles.json` (without silently auto-starting on boot), delegated `settings:apply-preset` to `manager.applyPreset()` (fixing leaked permissions on preset narrowing), added dynamic `getCharacters()` so downloaded library characters appear immediately, and added live `local-ai` Ollama pack detection on explicit Settings open (zero network calls on Classic startup).
- **Platform honesty (`registry.mjs`, `settings-controller.mjs`)**: Restricted Windows-only `computer-control` to `platforms: ["win32"]` and made `voice-output` / `screen-vision` capability notes platform-aware.
- **Classic-mode tab laziness (`companions.mjs`)**: Opening the **Memory** or **Goals & Timers** tabs no longer creates empty `memory.sqlite` / `goals.sqlite` files or starts `goalsTimer` when no data exists yet.
- **Prompt-injection & Electron hardening (`tiered-assistant.mjs`, `uia.mjs`, `window.mjs`, `overlay.html`)**: Case-insensitive whitespace-tolerant `</UNTRUSTED_NOTES>` escaping, `windowsHide: true` + `maxBuffer` on UIA `listWindows()`, `will-redirect` blocking on all 3 windows, and `base-uri 'none'; form-action 'none'` in `overlay.html` CSP.
- **Original IP-clean social preview & README hero**: Replaced EVE-depicting `social-preview.png` and README showcase with original astronaut branding and Capability Settings UI screenshots.

### Added
- **Deterministic architecture guardrails (`test/architecture-guardrails.test.mjs`)**: 8 static boundary tests enforcing decoupling, IPC/CSP/navigation guards, `control-service` contract, platform honesty, and regex escaping.
- **Property-based invariant tests (`test/formal-invariants.test.mjs`)**: 1,200 deterministic randomized transitions verifying `createCapabilityManager` and `createCoordinatorPair` safety invariants.
- **Consolidated verification report (`docs/Verification-Report-v0.4.0-beta.2.md`)** and release notes (`docs/Release-Notes-v0.4.0-beta.2.md`).

## [v0.4.0-beta.1] — 2026-12-26 (Superseded Beta Draft)

### Added
- **Capability Manager (`app/capabilities/`)**: Per-character independent toggles, operation-specific dependencies (no forced LLM for deterministic commands/timers), serialized lifecycle state machine, rollback-safe presets, and `dc-pack-v1` verified-bytes archive installer with TOCTOU snapshot and Windows trailing-dot/ADS/reserved-name defense.
- **Capability Settings UI (`app/settings/`)**: Sandboxed 4-tab Electron window (**Capabilities**, **Chat & Commands**, **Memory**, **Goals & Timers**), strict CSP, 5-field IPC guard, explicit permission prompts, **Restore Classic**, and **Emergency Stop (`Ctrl+Alt+Shift+X`)**.
- **Artificial Life Engine (`app/life/`)**: LLM-independent utility AI, bounded drives, circadian sleep/wake cycles, habituation, hysteresis, and character-specific animation resolution.
- **Standalone Operational Goals (`app/agent/goals-store.mjs`)**: SQLite timers, reminders, and event watches completely decoupled from optional AI memory, with crash-safe restart recovery (`resumeAfterRestart`) across all installed characters.
- **Hardened 8-Type Memory (`app/memory/`)**: Instance-owned SQLite store with sticky untrusted taint, consolidation, provenance sanitization, binary metadata redaction, JSON export download, and deletion propagation.
- **Tiered Intelligence & Safety (`app/agent/`, `app/safety/`)**:
  - Tier 0 deterministic command runner (`deterministic-runner.mjs`, `router.mjs`).
  - Tier 1/2 optional local Ollama client (`local-llm.mjs`) and `tiered-assistant.mjs` (zero silent cloud fallback, `<UNTRUSTED_NOTES>` delimiter escaping).
  - Independent fail-closed `supervisor.mjs` with task-scoped `ExecutionContext`, `createCoordinatorPair()` hiding `leaseId` from peers, redacted `audit.mjs`, and `action-validator.mjs`.
- **Desktop Perception (`app/agent/perception/`)**:
  - Windows UI Automation (`uia.mjs`) with `filterUiaTree()` password redaction and `HWND`-scoped inspection.
  - Zero-download **Windows Native OCR** (`win-ocr.mjs`, `~223 ms`, env-var path passing).
  - SHA-256 frame-deduplicated screen capture (`screen.mjs`).
  - Audited coordinate transforms (`coordinates.mjs`: DPI, crops, negative monitor origins, strict `NaN`/bounds binding checks).
- **Integrated Restricted Computer Control (`app/agent/control-service.mjs`, `app/agent/actions/platform/win32.mjs`)**: Wired into `app/companions.mjs` disabled by default with **empty `allowedApps: []`**, Guide/Dry-run read-only, fail-closed `TokenElevation` + `TokenIntegrityLevel`, full target binding, confirmed held-input release, `try/catch/finally` lease quarantine, and vision-grounded clicks disabled.
- **Optional Adapters (contract-tested)**: Scoped `browser-dom.mjs`, BYOK `cloud-realtime.mjs` (`openai-realtime` / `gemini-live`), optional `meg-adapter.mjs` (Guide mode + strict scope subsetting), and lazy warm `app/voice/worker.mjs` (Whisper + Windows SAPI fallback).
- **Documentation & Media**: `docs/Architecture.md`, `docs/Benchmarks.md`, `docs/Setup-and-Limitations.md`, `docs/Living-Companion.md`, `docs/Release-Notes-v0.4.0-beta.1.md`, `SECURITY.md`, updated `NOTICE.md` (flagging `piper-tts 1.4.2` as `GPL-3.0-or-later`), verified screenshots, social preview, and H.264 demo video.

### Fixed
- **Windows 11 Notepad Unicode typing drop/repeat (`a3d728f`)**: Switched `win32.mjs` to separate Unicode `keydown` / `keyup` events (`10 ms` default delay, `45 ms` self-injection `GetLastInputInfo` window), passing exact 34/34 character UIA readback on `"Beta check: EVE typed this safely."`.
- **Security & Review Hardening**: Closed all findings across Task 0, Task 2, Task 4, Task 5, Task 6, Milestone A, Milestone B (`721acd5`, `33dec96`), Final Review (`00a7b60`), and Post-Fix Re-Review (`926c36f`, `4c7fd24` — verdict `APPROVED`).
- **Asset Test Path Resolution**: `test/optional-models.mjs` resolves `COMPANIONS_MODELS_DIR` and `previews/` fallback across `eve.test.mjs` and `studio.test.mjs` without breaking asset-free CI.

### Known Beta Limitations
- Human microphone testing (Indian English, Telugu, mixed commands, noise), physical multi-monitor hardware, live cloud BYOK / `MEG` CLI testing, and 8 optional downloadable GLBs remain pending external verification.

## [v0.3.0] — Prior Release
- Classic 3D desktop companions with offline library downloads, gestures, window seating, and optional coding plugin hooks.

## [v0.2.0] — Prior Release
- Initial multi-platform desktop companions release.
