# Changelog

All notable changes to Desktop Companions are documented in this file.

## [v0.4.0-beta.1] — 2026-12-26 (Public Beta on `feat/living-companion`)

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
