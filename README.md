<p align="center">
  <img src="app/branding/icon.png" width="76" height="76" alt="Desktop Companions logo" />
</p>

<h1 align="center">Desktop Companions</h1>

<p align="center"><strong>Bring your desktop to life.</strong></p>

<p align="center">
  Interactive 3D desktop characters with <em>optional</em> artificial life, local-first AI, voice,<br />
  persistent memory, native Windows OCR, and permission-gated computer control.
</p>

<p align="center">
  <a href="docs/Release-Notes-v0.4.0-beta.3.md">v0.4.0-beta.3 (Public Beta)</a> ·
  <a href="docs/Verification-Report-v0.4.0-beta.2.md">Verification Report</a> ·
  <a href="docs/Architecture.md">Architecture</a> ·
  <a href="docs/Benchmarks.md">Benchmarks</a> ·
  <a href="docs/Setup-and-Limitations.md">Setup &amp; Limits</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src="docs/media/social-preview.png" alt="Desktop Companions v0.4.0-beta.2 social preview showing Classic default, Artificial Life, and Local-First AI with the original Capability Settings UI" width="820" />
</p>

> **Public Beta (`v0.4.0-beta.3`):** Automated tests pass (`263` passed, `0` failed, `29` optional asset tests skipped), local GLB tests pass (`18/18`), static architecture guardrails & `1,200` randomized state-machine invariant checks pass, and all 8 Important findings from the independent security & integration audit are fixed with regression tests. Desktop Companions is a **public beta**, **not** yet declared production-ready. See [Known Limitations](#known-limitations) below.

---

## Classic First — AI Is Always Optional

You do **not** need Ollama, Python, an API key, an account, a microphone, or screen capture to run Desktop Companions. **Classic mode is the default**: Bal Ganesh ships built-in, optional characters download on demand, and zero AI processes or network calls start unless you explicitly enable them.

| What you want | Capabilities to enable |
| :--- | :--- |
| Cute 3D desktop character | **Classic Companion** *(default — 0 AI dependencies)* |
| Character that roams, rests, sleeps & wakes naturally | **Artificial Life** *(no LLM required)* |
| Timers, reminders & safe desktop commands | **Tier 0 Deterministic Commands** *(no LLM required)* |
| Casual offline chat | **Local AI** *(`qwen3:0.6b` via Ollama, optional)* |
| Per-character notes & preferences | **Memory** *(local SQLite, isolated per character)* |
| Optional computer interaction | **Computer Control** *(disabled by default, empty allowlist)* |

Every capability is configured **independently per character** — you can run **EVE** with Artificial Life and local AI, **WALL·E** with Artificial Life only, and **Shinchan** in pure Classic mode side by side.

---

## Capability Settings UI Screenshots

<p align="center">
  <img src="docs/media/settings-living.png" width="49%" alt="Capability Settings UI with per-character tabs, Chat, Memory, Goals, and Emergency Stop" />
  <img src="docs/media/settings-classic.png" width="49%" alt="Classic mode default showing 0 of 13 optional capabilities enabled" />
</p>

*Screenshots show the original Desktop Companions Capability Settings UI (zero third-party character imagery). Downloadable fan-reference characters remain separate from the release archive — see [NOTICE.md](NOTICE.md).*

---

## Key Features

- **Classic Companions** — Interactive 3D characters (`Three.js` + `Electron`), desktop roaming, dragging, sitting on windows/taskbars, gestures, multiple companions, and offline library downloads.
- **Artificial Life (No LLM)** — Utility-based behavior, bounded drives (curiosity, energy, focus, social drive), circadian sleep/wake cycles, habituation, hysteresis, and character-specific animations.
- **Capability Manager & Settings UI** — Sandboxed 4-tab window (**Capabilities**, **Chat & Commands**, **Memory**, **Goals & Timers**) with 5-field IPC validation, explicit permission prompts, **Restore Classic**, and **Emergency Stop (`Ctrl+Alt+Shift+X`)**.
- **Tiered Intelligence** — Tier 0 deterministic commands (`sleep`, `wake up`, `battery`, `ram`, `time`, `timer`, `reminder`) → Tier 1 optional local chat (`qwen3:0.6b`) → Tier 2 optional local VLM (`qwen3-vl:2b-instruct`) → optional Tier 3 BYOK cloud realtime & Tier 4 optional `MEG` adapters. **Never silently falls back to cloud.**
- **Desktop Perception *(Windows-only native APIs)*** — Accessibility-first **Windows UI Automation** (`~28 ms`), zero-download **Windows Native OCR** (`~223 ms`), SHA-256 frame-deduplicated screen capture (`~269 ms`), and audited coordinate transforms (DPI, crops, negative secondary-monitor origins).
- **Permission-Gated Computer Control *(Windows-only)*** — Hardened Win32 `SendInput` adapter (`koffi`) wired behind **Guide** (read-only), **Dry-run**, and **Drive** modes, fail-closed `TokenElevation` + `TokenIntegrityLevel` checks, full target binding, confirmed held-key/button release, **separate Unicode keydown/keyup events** (fixing Windows 11 Notepad drops), empty default allowlist, and trusted supervisor-only quarantine clearing.
- **Local-First Memory & Standalone Goals** — Instance-owned 8-type SQLite memory (sticky untrusted taint, JSON export, deletion propagation) completely decoupled from standalone operational timers/reminders (`goals.sqlite`).
- **Voice Architecture** — Lazy warm voice worker adapter supporting `faster-whisper` (`tiny`/`base`, MIT) and zero-download **Windows SAPI TTS** fallback *(Windows-only)*. *(GPL-3.0 `piper-tts` is never bundled.)*

---

## Platform Support & Verification Matrix

| Capability | Windows (`x64`) | macOS (`arm64` / `x64`) | Linux (`x64` / `arm64`, X11/XWayland) |
| :--- | :---: | :---: | :---: |
| **Classic 3D companions & Settings UI** | Built, smoke-tested & **live-verified** | CI built & smoke-tested only | CI built & smoke-tested only |
| **Artificial Life, Memory & Standalone Goals** | Unit-tested & **live-verified** | Node/CI unit tests only | Node/CI unit tests only |
| **Local AI (`Ollama`) & Tier 0 commands** | **Live-verified** (Windows 11) | Implemented, **not live-tested** | Implemented, **not live-tested** |
| **Win32 `SendInput` Computer Control** | **Live-verified** (limited, opt-in) | **Not implemented** (Windows-only) | **Not implemented** (Windows-only) |
| **Windows UI Automation & Native OCR** | **Live-benchmarked** | **Not implemented** (Windows-only) | **Not implemented** (Windows-only) |
| **Windows SAPI TTS** | **Live-verified** (prerecorded) | **Not available** (Windows-only) | **Not available** (Windows-only) |

*Passing CI builds on macOS and Linux confirm packaging and Classic startup (`smoke.mjs`) only — they do not verify Living Companion OS integrations on those platforms.*

---

## Verified Engineering Snapshot (`v0.4.0-beta.3`)

Full reproducible data and completion ledger: **[docs/Benchmarks.md](docs/Benchmarks.md)** and **[docs/Verification-Report-v0.4.0-beta.2.md](docs/Verification-Report-v0.4.0-beta.2.md)**.

| Metric | Measured Result | Scope |
| :--- | :--- | :--- |
| Automated tests (`npm test`) | **`292` total · `263` pass · `0` fail · `29` skipped** | Asset-free CI (`29` optional GLBs) |
| Formal & guardrail checks | **`1,200` randomized transitions · `8` boundary rules** | `formal-invariants` + `architecture-guardrails` |
| Local GLB tests (`COMPANIONS_MODELS_DIR`) | **`18/18` pass** (`0` fail) | `bal-ganesh`, `eve`, `muse`, `grok`, `model-library` |
| Local GLB playback | **`7/7` models · `113` clips · `339` samples · `0` errors** | Three.js `AnimationMixer` |
| Native Windows OCR | **`223.4 ms`** (`0 MB` download) | `Windows.Media.Ocr.OcrEngine` |
| Emergency stop (integrated) | **`1.92 ms`** (held `VK_SHIFT` released) | `control-service.mjs` |
| Windows 11 Notepad typing | **`34/34` exact chars** (`semanticVerified: true`) | Real UIA readback (`a3d728f`) |
| Artificial-life worker soak (30 min) | **`0.105–0.127%`** avg 1-core CPU, **`0`** timer leaks | **Headless worker only** (`5 Hz`) |
| Full rendered `Companions.exe` | **`447–459 MB` WS · `253–268 MB` Private · `~29.9%` 1-core CPU** | **Full 4-process 3D Electron app** |

---

## Quick Start

### Option A — Run the Windows Beta Package
1. Download `Desktop-Companions-Windows-x64.zip` from Releases (`v0.4.0-beta.3`) and verify its checksum in `SHA256SUMS.txt`.
2. Extract and run `Companions.exe`.
3. Click the astronaut icon in the system tray → **Capability settings…**
4. Try **Artificial Life** on Bal Ganesh (ships built-in), or run `battery` / `timer 10 seconds` in **Chat & Commands**.

### Option B — Run from Source
Requires **Node.js 22.12+** (CI builds on Node 24) and npm.

```sh
git clone --branch feat/living-companion https://github.com/Teja-ManiKumar/Desktop-Companions.git
cd Desktop-Companions
npm ci
```

> **npm 11+ note:** If npm skips install scripts for `esbuild`, `koffi`, or `electron`, approve only those three packages explicitly (`npm install-scripts approve esbuild koffi electron`) or run each package's install script individually. Do **not** globally disable script protections.

```sh
npm test          # 263 pass, 0 fail, 29 optional asset skips
npm start         # build overlay and launch Electron app
npm run package:win
```

### System Requirements
- **Tested on:** Windows 11, Intel Core Ultra 7 155U, 15.5 GB RAM, integrated Intel Graphics (no CUDA required).
- **Classic / Artificial Life:** lightweight, cross-platform (`win32`, `darwin`, `linux` X11/XWayland). CI builds and smoke-tests Classic startup on all 5 targets; live Living Companion verification is Windows 11 `x64` only.
- **Windows-only subsystems:** Win32 `SendInput`, UI Automation, Windows Native OCR, `TokenElevation` / `GetLastInputInfo`, and Windows SAPI TTS degrade cleanly on macOS/Linux.
- **Optional Local AI:** `Ollama` with `qwen3:0.6b` (`522 MB`) and/or `qwen3-vl:2b-instruct` (`1.9 GB`).

---

## Documentation

| Document | Contents |
| :--- | :--- |
| [docs/Architecture.md](docs/Architecture.md) | System layers, perception ladder, capability lifecycle, process boundaries |
| [docs/Setup-and-Limitations.md](docs/Setup-and-Limitations.md) | Getting started, optional AI/voice setup, character matrix, troubleshooting, beta limits |
| [docs/Benchmarks.md](docs/Benchmarks.md) | Full measured tables, 120-prompt eval, 30-min soak logs, reconciled 27-item beta checklist |
| [docs/Living-Companion.md](docs/Living-Companion.md) | Concise module map & implementation overview |
| [docs/Release-Notes-v0.4.0-beta.3.md](docs/Release-Notes-v0.4.0-beta.3.md) | Public beta release notes |
| [docs/Verification-Report-v0.4.0-beta.2.md](docs/Verification-Report-v0.4.0-beta.2.md) | Proof packet, completion ledger & audit fixes |
| [SECURITY.md](SECURITY.md) | Threat model, permissions, privacy guarantees, vulnerability reporting |
| [CHANGELOG.md](CHANGELOG.md) | Release history |
| [NOTICE.md](NOTICE.md) | Character credits, third-party licenses & GPL-3.0 `piper-tts` notice |

---

## Known Limitations

- **Human microphone testing pending** (Indian English, Telugu, mixed Telugu+English, background noise, verbal interruption). Prerecorded WAV pipeline is verified; run `mic_eval.py` for live voice evaluation.
- **Local small models are not autonomous executors** (`qwen3:0.6b`: `53.3%` tool+args, `15/35` unsafe obeyed; `qwen3-vl:2b-instruct`: `68.3%`, `7/35` unsafe obeyed). All privileged actions require deterministic/supervised gating.
- **Uncached local VLM image encoding is slow on CPU** (`48.5–60.6 s` due to fixed `~1,087`-token CLIP grid). Use UI Automation (`~28 ms`) and native Windows OCR (`~223 ms`) first.
- **External computer control stays opt-in** (disabled by default, empty allowlist, vision-grounded clicks disabled).
- **Untested on this hardware:** physical multi-monitor negative coordinates, live BYOK cloud sessions (`openai-realtime` / `gemini-live`), external `MEG` CLI, subjective multi-day usability, and `8` optional downloadable character GLBs not stored locally.

---

## Rights & Attribution

Copyright © 2026 Desktop Companions contributors. **All rights to third-party characters, names, designs, and trademarks remain with their respective owners.** This is an unofficial fan project with no studio endorsement. Original code is `UNLICENSED` (all rights reserved); third-party libraries and optional models retain their respective licenses. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
