# Living Companion Architecture & Guide (`feat/living-companion`)

Desktop Companions remains a standalone, lightweight 3D desktop companion by default (**Classic mode**). Every Living Companion capability is optional, lazy-loaded, and configured independently per character.

## Modules Added

- **Capabilities (`app/capabilities/`):** `registry.mjs`, `presets.mjs`, `profiles.mjs`, `installer.mjs` (`dc-pack-v1` verified-bytes extraction, TOCTOU snapshot, zip-slip / Windows trailing-dot / ADS / reserved-name defense), `manager.mjs` (serialized lifecycle, operation-specific dependencies), `runtime-host.mjs`.
- **Settings UI (`app/settings/`):** Sandboxed per-character panel with **Capabilities**, **Chat & Commands**, **Memory**, and **Goals & Timers** tabs, strict CSP, 5-field IPC guard, explicit permission prompts, **Restore Classic**, and **Emergency Stop (`Ctrl+Alt+Shift+X`)**.
- **Artificial Life (`app/life/`):** LLM-independent utility AI, drive vector, circadian sleep/wake, habituation, hysteresis, and clip resolution.
- **Safety & Privacy (`app/safety/`):** Fail-closed `supervisor.mjs` with task-scoped `ExecutionContext`, `ipc-guard.mjs`, `permissions.mjs`, `privacy.mjs`, `cancellation.mjs`, and redacted `audit.mjs`.
- **Agent & Execution (`app/agent/`):**
  - `router.mjs` + `deterministic-runner.mjs` (Tier 0, zero LLM)
  - `goals-store.mjs` (standalone SQLite timers/reminders, independent of `app/memory/`)
  - `local-llm.mjs` (Ollama client, timeouts, `AbortSignal`, no `<think>`-stripping hack)
  - `tiered-assistant.mjs` (Tier 0 → Tier 1 → Tier 2, zero silent cloud fallback)
  - `action-validator.mjs` (rejects malformed/unknown actions, flags consequential ops)
  - `coordinator.mjs` (`createCoordinatorPair()` — trusted supervisor token; peer cannot read `leaseId` or clear quarantine)
  - `execution-router.mjs` (`deterministic` → `uia` → `browser_dom` → `win32` → `vision`)
  - `perception/{coordinates,screen,uia}.mjs` (audited DPI/crop/negative-monitor transforms, SHA-256 frame dedup, untrusted UIA tagging)
  - `actions/platform/win32.mjs` (hardened `koffi` `SendInput`, fail-closed `TokenElevation` + `TokenIntegrityLevel`, full target binding, `GetLastInputInfo` override, confirmed held-input release — **kept opt-in / unwired with empty `allowedApps` by default**)
  - `actions/browser-dom.mjs` (origin allowlist, untrusted text, injection flagging, submit confirmation)
  - `cloud-realtime.mjs` (optional BYOK OpenAI Realtime / Gemini Live adapter with request/time caps)
  - `meg-adapter.mjs` (optional MEG delegation enforcing Guide mode and scope narrowing)
- **Memory (`app/memory/`):** Instance-owned 8-type SQLite store with sticky untrusted taint, consolidation, provenance sanitization, and deletion propagation (lazy — never opened in Classic mode).
- **Voice (`app/voice/worker.mjs`):** Lazy warm worker adapter (`faster-whisper` tiny/base + optional external Piper or zero-download Windows SAPI fallback).

## Hardware & Safety Defaults

- **Target baseline:** Intel Core Ultra 7 155U, 15.5 GB RAM, integrated Intel Graphics, Windows 11.
- **No mandatory downloads:** Classic mode opens `0` AI processes, `0` mic/screen captures, and `0` AI network calls.
- **Provisional local models (optional):** `qwen3:0.6b` (`522 MB`, Apache-2.0) for lightweight chat; `qwen3-vl:2b-instruct` (`1.9 GB`, Apache-2.0, `think=0`) for optional visual grounding/OCR (`qwen3:4b` deferred).
- **Perception & Control (`app/agent/`):**
  - `perception/{coordinates,screen,uia,win-ocr}.mjs` (audited DPI/crop/negative-monitor transforms, SHA-256 frame dedup, untrusted UIA with `filterUiaTree`, zero-download Windows Native OCR `~223 ms`)
  - `control-service.mjs` (integrated fail-closed Win32 control service wired into `app/companions.mjs`, disabled by default with **empty `allowedApps: []`**, Guide/Dry-run read-only, vision clicks disabled, `try/catch/finally` lease quarantine)
- **Verification Snapshot (`HEAD 4c7fd24`, Reviewer `APPROVED`):**
  - `npm test`: `279 total · 250 pass · 0 fail · 29 skipped` (optional GLBs).
  - Local GLBs: `14/14` tests (`bal-ganesh`, `eve`, `muse`, `grok`); `7/7` GLBs Three.js `AnimationMixer` playback (`113` clips, `0` bad transforms).
  - 30-min real wall-clock soak (`1`/`3`/`5` companions @ 5 Hz, `5` teardown cycles): `0.105–0.127%` avg single-core CPU, flat RSS/heap, `0` timers after `dispose()`.
  - Known external blockers: live human microphone test, physical multi-monitor hardware, live cloud BYOK credentials, external `meg` CLI, and remaining 8 optional downloadable GLBs.
