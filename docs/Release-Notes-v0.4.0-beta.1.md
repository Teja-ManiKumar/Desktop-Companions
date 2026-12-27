# Desktop Companions `v0.4.0-beta.1` (Public Beta)

Desktop Companions has evolved into an interactive 3D desktop companion platform with **optional** artificial life, local-first AI, voice, persistent memory, native Windows OCR, and permission-gated computer control.

**Classic mode remains the default** — no AI model, Python runtime, API key, account, microphone, or screen capture is required.

## Highlights
- **Per-Character Capability Settings UI** (4 sandboxed tabs: **Capabilities**, **Chat & Commands**, **Memory**, **Goals & Timers**, strict 5-field IPC guard, **Restore Classic**, and **Emergency Stop `Ctrl+Alt+Shift+X`**).
- **Artificial Life Engine (No LLM)** with utility AI, circadian sleep/wake cycles, habituation, and hysteresis.
- **Standalone Operational Goals** (`goals.sqlite`, independent of optional AI memory) & **Hardened 8-Type Memory** (`memory.sqlite`, sticky untrusted taint, JSON export).
- **Tiered Intelligence** (`Tier 0` deterministic → `Tier 1` optional `qwen3:0.6b` → `Tier 2` optional `qwen3-vl:2b-instruct` → optional `Tier 3/4` cloud/MEG adapters; zero silent cloud fallback).
- **Fast Native Perception**: Windows UI Automation (`~28 ms`) and zero-download **Windows Native OCR** (`~223 ms`, `271×` faster than uncached VLM encoding on CPU).
- **Restricted Computer Control (Opt-In, Empty Allowlist Default)**: Hardened `koffi` Win32 `SendInput` wired behind `createControlService()`, Guide/Dry-run read-only, `TokenElevation` + `TokenIntegrityLevel`, full target binding, confirmed held-input release, lease quarantine on throws, and vision clicks disabled.
- **Real Windows 11 Bug Fix (`a3d728f`)**: Separate Unicode keydown/keyup events (`10 ms` default delay) fix dropped/repeated characters in Windows 11 XAML/RichEdit Notepad (`34/34` exact readback).

## Verification Summary
- **`npm test`:** `279` total · `250` pass · `0` fail · `29` skipped (optional GLBs)
- **Independent Post-Fix Review (`4c7fd24`):** `APPROVED` (`0` Critical/Important open)
- **Local GLBs:** `7/7` models, `113` clips, `339` `AnimationMixer` samples, `0` bad transforms (`14/14` asset tests on `bal-ganesh`, `eve`, `muse`, `grok`)
- **Emergency stop:** `1.92 ms` (held `VK_SHIFT` released)
- **30-min headless life-worker soak (`1`/`3`/`5` companions, `5 Hz`):** `0.105–0.127%` avg 1-core CPU, `0` timer leaks
- **Full rendered `Companions.exe` (`4` processes):** `447–459 MB` WS, `253–268 MB` Private, `~29.9%` 1-core CPU (3D WebGL overlay)

## Known Beta Limitations
- **Platform scope:** CI builds and smoke-tests Classic startup on all 5 platforms (`Windows-x64`, `macOS-arm64`, `macOS-x64`, `Linux-x64`, `Linux-arm64`). **Win32 `SendInput`, Windows UI Automation, Windows Native OCR, and Windows SAPI TTS are Windows-only** and live-verified on Windows 11 `x64` only.
- Human microphone testing (Indian English, Telugu, mixed commands, room noise) is still pending.
- Physical multi-monitor hardware, live BYOK cloud credentials, external `MEG` CLI, and 8 optional downloadable GLBs remain unverified.
- Windows package is unsigned (expect a SmartScreen prompt); macOS builds are ad-hoc signed and unnotarized.
- Original code remains `UNLICENSED` (all rights reserved); `piper-tts` (`1.4.2`) is `GPL-3.0-or-later` and is **not bundled**.
- Third-party character GLBs are **not bundled** in the release archive; `docs/media/eve-*` and `social-preview.png` depict EVE (Disney/Pixar *WALL·E*), whose underlying rights remain with the owner.

## Proposed PR Description (`feat/living-companion` → `main`)
**Title:** `feat: Living Companion platform — optional AI, artificial life, native OCR, memory, goals & hardened Win32 control (v0.4.0-beta.1)`

Adds the modular Living Companion platform while preserving Classic mode as the untouched zero-AI default. Verified across 250 passing tests, 7 local GLBs, real Windows 11 Notepad typing (`a3d728f`), real 30-min headless soak tests, and independent post-fix review (`APPROVED` on `4c7fd24`). Do not merge until final personal beta smoke testing is complete.
