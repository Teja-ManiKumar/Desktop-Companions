# Desktop Companions `v0.4.0-beta.3` (Public Beta)

Official public beta release of the Desktop Companions Living Companion platform — built and smoke-tested across all 5 platforms (`Windows-x64`, `Linux-x64`, `Linux-arm64`, `macOS-x64`, `macOS-arm64`).

**Supersedes `v0.4.0-beta.2`** (whose automatic `draft` job rejected `docs/media/eve-classic-vs-living.mp4` during `npm run starter`) and **`v0.4.0-beta.1`**.

## Classic First — AI Is Always Optional
No AI model, Python runtime, API key, account, microphone, or screen capture is required. Bal Ganesh ships built-in; all 13 Living Companion capabilities default to disabled and are configured independently per character.

## Highlights
- **Per-Character Capability Settings UI** (4 sandboxed tabs: **Capabilities**, **Chat & Commands**, **Memory**, **Goals & Timers**, 5-field IPC guard, **Restore Classic**, and **Emergency Stop `Ctrl+Alt+Shift+X`**).
- **Artificial Life Engine (No LLM)** with utility AI, bounded drives, circadian sleep/wake cycles, and persisted drive state.
- **Standalone Goals & Timers** (`goals.sqlite`) decoupled from **Hardened 8-Type Memory** (`memory.sqlite`, sticky untrusted taint, JSON export). Neither file is created until used.
- **Tiered Intelligence** (`Tier 0` deterministic → `Tier 1` optional `qwen3:0.6b` with on-demand Ollama detection → `Tier 2` optional `qwen3-vl:2b-instruct` → optional `Tier 3/4` contract adapters).
- **Windows-Only Native Perception & Opt-In Computer Control**: UI Automation (`~28 ms`), zero-download Windows Native OCR (`~223 ms`), and hardened Win32 `SendInput` (`isElevated` + `isBrowser`, `allowedApps: []` default, Guide/Dry-run read-only, separate Unicode keydown/keyup events fixing Windows 11 Notepad drops, wrap-safe 32-bit ticks, and `heldUnicode` emergency release).
- **IP-Clean Starter & Release Media**: Removed unreferenced `docs/media/eve-*` files; README hero and `social-preview.png` use only original astronaut branding and Capability Settings UI screenshots.
- **Deterministic Guardrails & Formal Invariants**: `test/architecture-guardrails.test.mjs` (`8/8` rules) and `test/formal-invariants.test.mjs` (`1,200` randomized state-machine transitions).

## Verification Summary
- **`npm test`:** **`292` total · `263` pass · `0` fail · `29` skipped** (optional GLBs)
- **Local GLB tests:** **`18/18` pass** (`bal-ganesh`, `eve`, `muse`, `grok`, `model-library`)
- **Emergency stop (integrated):** `1.92 ms` · **Notepad typing:** `34/34` exact chars (`a3d728f`)
- **30-min headless life-worker soak (`5 Hz`):** `0.105–0.127%` avg 1-core CPU, `0` timer leaks
- **Full rendered `Companions.exe` (`4` procs):** `447–459 MB` WS, `253–268 MB` Private, `~29.9%` 1-core CPU
- **Starter archive guardrail (`npm run starter`):** **PASS** (zero unexpected `.glb`/`.mp4` assets)

## Known Beta Limitations
- **Platform scope:** `Win32 SendInput`, Windows UI Automation, Windows Native OCR, and Windows SAPI TTS are **Windows-only**. macOS and Linux CI validate build, packaging, and Classic startup smoke tests (`smoke.mjs`) only.
- **Human microphone testing pending** (Indian English, Telugu, mixed commands, room noise, verbal barge-in).
- **Unverified external prerequisites:** physical multi-monitor hardware, live BYOK cloud credentials, external `MEG` CLI, and 8 optional downloadable GLBs absent from the beta machine.
- **Unsigned Windows binary** (SmartScreen warning expected); macOS builds are ad-hoc signed and unnotarized.
- **Licensing:** Original code remains `UNLICENSED` (all rights reserved); `piper-tts` (`1.4.2`) is `GPL-3.0-or-later` and is **not bundled**. Downloadable third-party GLBs are **not bundled**.
