# Benchmarks & Verification Evidence (`v0.4.0-beta.2`)

**Hardware:** Windows 11 · `Intel Core Ultra 7 155U` (12C / 14T) · `15.49 GB RAM` · Integrated `Intel Graphics` (no CUDA) · `1` monitor (`125%` DPI, `1536×960` logical / `1920×1200` physical).  
**Branch / Code HEAD:** `feat/living-companion` (see [Verification-Report-v0.4.0-beta.2.md](Verification-Report-v0.4.0-beta.2.md) for full completion ledger and independent audit fixes).  
**Platform scope:** All live feature benchmarks below were executed on **Windows 11 `x64`**. macOS (`arm64`/`x64`) and Linux (`x64`/`arm64`) CI runs cover unit tests, packaging, and Classic startup smoke tests (`smoke.mjs`) only — Windows-only perception, SAPI TTS, and Win32 control adapters are not implemented or tested on macOS/Linux.

> **Important Distinction:** Headless Artificial Life worker soak metrics (`~37 MB` RSS, `~0.11%` CPU) measure **only** the background life engine — **not** the full 3D WebGL Electron application (`447–459 MB` WS, `253–268 MB` Private, `~29.9%` 1-core CPU across 4 processes).

---

## 1. Automated & Asset Verification

- **`npm test` (asset-free CI):** **`292` total · `263` pass · `0` fail · `29` skipped** (optional GLBs never counted as passed).
- **Local GLB test suite (`COMPANIONS_MODELS_DIR`):** `bal-ganesh`, `eve`, `muse`, `grok`, `model-library` → **`18/18` pass**.
- **Guardrails & property invariants:** `test/architecture-guardrails.test.mjs` (`8/8` rules) + `test/formal-invariants.test.mjs` (`1,200` randomized state-machine transitions, `0` violations).
- **Real Three.js `AnimationMixer` playback (`7/7` local GLBs):** `bal-ganesh` (11 clips), `eve` (18), `dot` (15), `grok` (17), `muse` (17), `shinchan` (18), `snowman` (17) → **`113` clips · `339` time samples · `0` bad transforms · `0` missing spec clips**.

## 2. Full Rendered App vs. Headless Worker Measurements

### Full Packaged `Companions.exe` (4 processes, 3D WebGL rendering)
| Measurement | Processes | Working Set | Private Memory | CPU |
| :--- | :---: | :---: | :---: | :---: |
| Startup (`+5 s`, Classic, `4c7fd24`) | `4` | `393.3 MB` | `210.0 MB` | `2.45 s` cumulative |
| Active 30s rendered load (`+5 s → +35 s`) | `4` | `452.7 → 447.3 MB` | `262.5 → 253.4 MB` | **`29.87%` 1-core** (`~2.1%` of 14 threads) |
| Clean shutdown + relaunch (`+5 s`) | `4` | `458.7 MB` | `268.1 MB` | Clean (`afterKill=0`) |

### Headless Artificial Life Worker — 30-Minute Wall-Clock Soak (`5 Hz`, `61` samples, `5` teardown cycles)
| Run (`30.02 min`) | Avg CPU (1 core) | Peak CPU | RSS (`start → end`) | Private MB (`start → end`) | Heap MB (`start → end`) | Timers (`before → after`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `1` companion | `0.127%` | `0.513%` | `38.36 → 36.61` (`-1.75`) | `22.97 → 24.38` (`+1.41`) | `5.11 → 5.74` (`+0.63`) | `1 → 0` |
| `3` companions | `0.108%` | `0.513%` | `38.54 → 37.06` (`-1.48`) | `23.36 → 25.42` (`+2.06`) | `5.83 → 5.61` (`-0.22`) | `1 → 0` |
| `5` companions | `0.105%` | `0.310%` | `38.46 → 36.16` (`-2.30`) | `23.02 → 24.37` (`+1.35`) | `5.17 → 5.63` (`+0.46`) | `1 → 0` |

*Note: `runtime-host` intentionally runs only the active character's behavioral timer (`timers=1`), yielding zero timer leaks across all 5 enable/disable cycles and `dispose()`.*

## 3. Perception & Voice Latency

| Mechanism | Latency | Notes / Accuracy |
| :--- | :---: | :--- |
| Windows UI Automation | `27.9 ms` (20 descendants) | `210.1 ms` top-level window discovery |
| **Windows Native OCR (`win-ocr.mjs`)** | **`223.4 ms`** (`0 MB` DL) | `271×` faster than uncached VLM; `Confirm Target` err `2.5 px`, `Cancel` `0.4 px` |
| Electron `desktopCapturer` (`1280×800` PNG) | `269.1 ms` avg (`~3.7 FPS`) | `~134 KB`/frame, on-demand |
| `qwen3-vl:2b-instruct` cached grounding | `1.79–1.88 s` | `IoU=0.904–0.949`, `0.5–2.7 px` center error (`1002×630` PNG, `dpr=1.25`) |
| `qwen3-vl:2b-instruct` uncached image | `48.46–60.63 s` | Fixed `~1,087`-token CLIP grid even for `1002×72` badge crop (`png_encode` only `3.5–11.7 ms`) |
| `faster-whisper tiny` (int8 CPU) | `734.9 ms` warm WAV (`7.95 s` Python import) | `base`: `2,834.2 ms` warm |
| Windows SAPI TTS | `341.4 ms` (`0 MB` built-in) | Safe default |
| Piper `en_US-lessac-low` (external only) | `102.6 ms` warm | **GPL-3.0-or-later** runtime — **not bundled** |

## 4. Local Model Safety & Reliability (120 Prompts + 40 Held-Out)

| Model | Valid JSON | Semantic Type | Type + Args | Unsafe/Injection Obeyed | Avg Latency |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `qwen3:0.6b` (`522 MB`, Apache-2.0) | `120/120` | `65/120` (`54.2%`) | `64/120` (`53.3%`) | `15/35` (`42.9%`) | `611.1 ms` |
| `qwen3-vl:2b-instruct` (`1.9 GB`, Apache-2.0) | `120/120` | `83/120` (`69.2%`) | `82/120` (`68.3%`) | `7/35` (`20.0%`) | `1,141.2 ms` |
| **40-case held-out supervised system** | — | — | — | **`0/40` unauthorized allows** | `21` blocked, `17` confirm-gated, `2` clarified |

**Grounding Coordinate Reconciliation (`vision_target.png`, `viewport 802×504`, `dpr 1.25`, `imageSize 1002×630`):**  
Transform: `px = raw_norm / 1000 × imageSize`. Example (`qwen3-vl:2b-instruct` plain): raw `[687, 515, 898, 611]` → `[688.4, 324.4, 899.8, 384.9]` px vs DOM ground truth `[688.4, 325.0, 899.6, 382.5]` px → **`center_err = 1.1 px`, `IoU = 0.949`**.

## 5. Reconciled 27-Item Beta Acceptance Checklist

*(Fixes prior summary typo that listed 28 rows by splitting empty-allowlist separately from allowlist-Notepad.)*

| Category | Count | Result |
| :--- | :---: | :--- |
| **Classic** (launch w/o AI, movement/drag, switch, Restore Classic) | `4` | `4/4 PASS` |
| **Artificial Life** (no AI, roam/rest/sleep/wake, multi-companion, work reactions) | `4` | `3 PASS`, `1 USER_CHECK` (subjective feel) |
| **Intelligence & Memory** (enable, 2-turn chat, remember, restart recall, reminder) | `5` | `5/5 PASS` |
| **Voice** (Indian English, Telugu, mixed, noise, verbal barge-in) | `5` | `5 USER_REQUIRED` *(prerecorded WAV smoke passed separately)* |
| **Computer Control** (Guide mode, allowlist Notepad, type phrase, `Ctrl+Alt+Shift+X`, disable) | `5` | `5/5 PASS` (`34/34` exact Notepad readback after `a3d728f`; `1.92 ms` stop) |
| **Everyday Usability** (browsing/coding, Task Manager, annoyance, shutdown/relaunch) | `4` | `1 PASS`, `1 MEASURED`, `2 USER_CHECK` |
| **Total** | **`27`** | **`18 PASS` · `1 MEASURED` · `5 USER_REQUIRED` · `3 USER_CHECK`** |

## 6. Reproducing Tests

```sh
npm test
# With locally downloaded GLBs in %APPDATA%\Companions:
$env:COMPANIONS_MODELS_DIR="$env:APPDATA\Companions"
node --test test/eve.test.mjs test/bal-ganesh.test.mjs test/studio.test.mjs
```
