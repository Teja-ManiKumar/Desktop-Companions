# Verification Proof & Completion Ledger (`v0.4.0-beta.2`)

## Verification Proof

- **Scope & Risk:** Living Companion platform (`app/capabilities/`, `app/settings/`, `app/life/`, `app/memory/`, `app/safety/`, `app/agent/`, `app/voice/`, `app/companions.mjs`, docs & CI) — **`High`** (IPC, Win32 input injection, SQLite persistence, permission boundaries)
- **Static Checks:**
  - `audit_repo.mjs` → **PASS** (`138` files scanned, `0` suppressions, `0` prose bloat)
  - `test/architecture-guardrails.test.mjs` → **PASS** (`8/8` boundary rules)
  - `git grep` secret/path leak scan → **PASS** (`0` leaks)
- **Property / Formal Invariants:** `test/formal-invariants.test.mjs` → **PASS** (`600` randomized `createCapabilityManager` transitions + `600` randomized `createCoordinatorPair` transitions; `0` violations, `0` handle leaks)
- **Tests:**
  - `npm test` (asset-free CI) → **PASS** (`292` total · `263` pass · `0` fail · `29` skipped optional GLBs)
  - Local GLB tests (`COMPANIONS_MODELS_DIR`) → **PASS** (`18/18`: `bal-ganesh`, `eve`, `muse`, `grok`, `model-library`)
- **Runtime / UI Evidence:**
  - Live `Companions.exe` clean-extract verification performed on `v0.4.0-beta.2` package (see Section 13 results in release report)
  - Live Windows 11 Notepad typing: `34/34` exact chars (`a3d728f`)
  - Live integrated emergency stop: `1.92 ms` (held `VK_SHIFT` released)
  - Live 30-min headless life-worker soak: `0.105–0.127%` avg 1-core CPU, `0` timer leaks
  - Full rendered 4-process `Companions.exe`: `447–459 MB` WS, `253–268 MB` Private, `~29.9%` 1-core CPU
- **Negative / Edge Cases Checked:**
  - `elevated: true` target → blocked by `supervisor.evaluate()` (`uipi-elevated-target`)
  - Missing `uiaTarget` → fails closed (`unverified-target`) instead of fake `originVerified: true`
  - Preset narrowing (`computer-control` → `living`) → prunes unneeded permissions
  - `revokePermission("computer-control")` with unconfirmed stop → quarantines instance & persists removal
  - Case-insensitive `</untrusted_notes >` injection → neutralized
  - Abort between Unicode keydown & keyup + 32-bit `GetTickCount()` wraparound → balanced keyup emitted
  - Opening Memory / Goals tabs on fresh Classic boot → `0` empty SQLite files created, `0` timers started
- **Suppression / Escape Audit:** `0` added across `138` scanned files
- **Unverified / Gaps:**
  - Human microphone tests (Indian English, Telugu, mixed Telugu+English, room noise, verbal barge-in)
  - Physical multi-monitor negative-coordinate testing
  - Live BYOK cloud sessions (`openai-realtime` / `gemini-live`) & external `MEG` CLI
  - 8 optional downloadable GLBs absent from beta machine
  - Online `npm audit` advisory check & live GitHub API/PR/release ops depend on network/OAuth availability
  - macOS/Linux live feature testing beyond CI build + Classic `smoke.mjs`
  - 60-min rendered-app soak (30-min headless worker soak completed; full rendered 30s active load measured)
- **Rule Opportunity:** Encoded via `test/architecture-guardrails.test.mjs` and `test/formal-invariants.test.mjs` (consider adding ESLint/dependency-cruiser as a future post-beta hardening PR).

---

## Completion Ledger

| Subsystem | Implementation | Runtime Integration | Tests | Verification | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Classic Companion** | `app/companions.mjs`, `overlay.js`, `library/` | Core app (default) | Unit + `smoke.mjs` + `18/18` local GLB | Clean-extract launch verified (`0` AI procs) | **Implemented & verified** |
| **Capability Manager & Settings UI** | `app/capabilities/*`, `app/settings/*` | Sandboxed 4-tab window + tray | `capabilities`, `runtime-host`, `settings-controller`, `formal-invariants` | Persistence, rollback, preset narrowing, dynamic Ollama status verified | **Implemented & verified** |
| **Artificial Life (no LLM)** | `app/life/*`, `runtime-host.mjs` | Overlay animation callbacks | `life-engine`, `runtime-host` + 30-min soak | `7/7` GLBs `113` clips, 30-min soak `0` leaks | **Implemented & verified** |
| **Tier 0 Deterministic Commands** | `router.mjs`, `deterministic-runner.mjs` | Wired to Settings UI | `deterministic-runner`, `agent-router-verifier` | Live commands, timers, queries verified | **Implemented & verified** |
| **Local AI (`Ollama`)** | `local-llm.mjs`, `tiered-assistant.mjs` | Wired to Chat tab + dynamic pack check | `tiered-assistant` + 120-prompt eval | Live `qwen3:0.6b` & `qwen3-vl:2b-instruct` measured | **Implemented & verified** |
| **Voice & Audio** | `app/voice/worker.mjs` | Lazy adapter | `voice-worker` + prerecorded WAV | Prerecorded SAPI/Whisper verified; **human mic pending** | **Partially verified (human mic pending)** |
| **Perception (UIA / Win OCR / Screen)** | `app/agent/perception/*` | `control-service.mjs` | `perception-and-routing`, `win-ocr` | Windows 11 UIA `27.9 ms`, OCR `223.4 ms`; Windows-only | **Implemented & verified (Windows-only)** |
| **Computer Control (Win32)** | `win32.mjs`, `control-service.mjs`, `supervisor.mjs` | Wired, **disabled by default**, `allowedApps: []` | `control-service`, `win32-adapter`, `agent-adversarial` | Real Notepad `34/34` chars, stop `1.92 ms`, audit fixes GREEN | **Implemented & verified (Windows-only, opt-in)** |
| **Memory (8-type SQLite)** | `app/memory/*` | Wired lazily to Memory tab | `memory-store` | Ownership, taint, export, lazy read verified | **Implemented & verified** |
| **Goals & Timers (standalone)** | `app/agent/goals-store.mjs` | Wired lazily to Goals tab | `agent-goals` | Standalone SQLite, restart recovery, lazy read verified | **Implemented & verified** |
| **Cloud AI / Browser DOM / MEG** | `cloud-realtime.mjs`, `browser-dom.mjs`, `meg-adapter.mjs` | Contract adapters (opt-in/unwired) | `adapters-tier234` | Contract-tested only; no live creds/`meg` CLI | **Externally blocked (contract-tested)** |
| **Wake Word / Proactive OS Daemon** | Registry entries + stubs | Disabled by default | Registry/manager lifecycle tests | Stub handles only; no daemon wired | **Partially implemented (beta)** |
| **Platform Parity (macOS/Linux native control/OCR/SAPI)** | Graceful `unsupported-platform` fallbacks | Disabled on non-`win32` | Non-`win32` fallback unit tests | Explicitly excluded from macOS/Linux claims | **Intentionally unsupported (beta)** |
