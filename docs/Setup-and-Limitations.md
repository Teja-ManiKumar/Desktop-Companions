# Setup, Compatibility & Beta Limitations

## 1. Getting Started

### Windows Packaged Beta
1. Extract `Desktop-Companions-v0.4.0-beta.2-Windows-x64.zip`.
2. Verify SHA-256 against `SHA256SUMS.txt`:
   ```powershell
   Get-FileHash .\Desktop-Companions-v0.4.0-beta.2-Windows-x64.zip -Algorithm SHA256
   ```
3. Launch `Companions.exe`. Bal Ganesh appears in Classic mode with zero AI processes.
4. Click the tray icon → **Capability settings…** to toggle optional capabilities per character.

## 2. Optional Local AI Setup (`Ollama`)

Only needed if you enable **Local AI** or **Screen Vision**:

```sh
ollama pull qwen3:0.6b            # 522 MB — fast casual chat (Apache-2.0)
ollama pull qwen3-vl:2b-instruct  # 1.9 GB — non-thinking optional vision/grounding (Apache-2.0)
```

- `qwen3:4b` is **deferred** for 15.5 GB RAM laptops under active dev workloads.
- Unloading a companion's Local AI capability never terminates an externally started Ollama server.

## 3. Optional Voice Setup

- **Zero-download default:** Windows SAPI TTS (`System.Speech.Synthesis`, `0 MB`).
- **Local STT (optional):** Python `faster-whisper` (`tiny` recommended for speed, MIT).
- **Piper TTS (optional external only):** `piper-tts 1.4.2` is **`GPL-3.0-or-later`** and is **not bundled** inside Desktop Companions.

## 4. Character & Asset Compatibility

| Character | Local Verification | Clips | Status |
| :--- | :--- | :---: | :--- |
| **Bal Ganesh** *(bundled)* | `bal-ganesh.test.mjs` + `AnimationMixer` | `11` | **Verified** |
| **EVE** *(downloadable)* | `eve.test.mjs` + `AnimationMixer` + MP4 demo | `18` | **Verified** |
| **Muse** *(downloadable)* | `studio.test.mjs` + `AnimationMixer` | `17` | **Verified** |
| **Grok** *(downloadable)* | `studio.test.mjs` + `AnimationMixer` | `17` | **Verified** |
| **Dot** *(downloadable)* | `AnimationMixer` | `15` | **Verified** |
| **Shinchan** *(downloadable)* | `AnimationMixer` | `18` | **Verified** |
| **Snowman** *(downloadable)* | `AnimationMixer` | `17` | **Verified** |
| `bb-8`, `big-hero`, `small-hero`, `baby-groot`, `wall-e`, Spider-Man suits | Not stored locally on beta machine | — | Skipped in CI (`29` optional asset tests) |

## 5. Computer Control & Privacy Defaults

- **Computer Control:** Disabled by default. Application allowlist is **empty (`[]`)** by default. Default mode is **Guide** (read-only). Vision-grounded coordinate clicks remain disabled.
- **Data Storage:** Preferences, `capability-profiles.json`, lazy `goals.sqlite`, and lazy `memory.sqlite` live under the OS `userData` directory (`%APPDATA%\Companions` on Windows). Disabling **Memory** stops new writes without deleting existing records.
- **Emergency Stop:** Press **`Ctrl+Alt+Shift+X`** or click **Emergency Stop** in Capability Settings.

## 6. Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| `npm ci` misses `esbuild`, `koffi`, or `electron` on npm 11+ | Approve only those 3 packages explicitly (`npm install-scripts approve esbuild koffi electron`) or run each package's install script. |
| `Emergency stop shortcut unavailable` | Another app holds `Ctrl+Alt+Shift+X`; use the **Emergency Stop** button in Capability Settings. |
| Local AI reply says `local-ai-disabled` | Enable **Local AI** explicitly for that character (never silently auto-enabled). |
| Local VLM takes ~50 s on a new screenshot | Expected on CPU-only laptops (fixed `~1,087`-token CLIP grid). Prefer UIA and Windows Native OCR. |
| High idle CPU while 3D companion renders | Expected (~29.9% of 1 core from Three.js WebGL overlay + 24 ms tick). Hide companion (`Alt+Shift+Space`) when on battery. |

## 7. Platform Verification & Known Beta Limitations

- **macOS & Linux verification scope:** GitHub Actions builds and smoke-tests Classic startup on `macOS-arm64`, `macOS-x64`, `Linux-x64`, and `Linux-arm64`. **Win32 `SendInput`, Windows UI Automation, Windows Native OCR, `TokenElevation` / `GetLastInputInfo`, and Windows SAPI TTS are Windows-only** and are **not** available or verified on macOS or Linux.
- **Live human microphone accuracy** (Indian English, Telugu, mixed Telugu+English, room noise, verbal barge-in) requires user testing.
- **Subjective multi-day UX / annoyance** testing is ongoing.
- **Physical multi-monitor negative coordinates** are unit-tested only (1 monitor attached during beta verification).
- **Live BYOK Cloud Realtime (`openai-realtime` / `gemini-live`) & external `MEG` CLI** are contract-tested only (no live credentials / `meg` binary on beta machine).
- **8 optional character GLBs** were not present locally for playback tests.
- **Unsigned Windows binary** (SmartScreen warning expected during beta).
- **Licensing & third-party media:** Original code remains `UNLICENSED` (all rights reserved) pending any future maintainer licensing decision. Downloadable third-party character GLBs are **not bundled** in the release archive; `docs/media/social-preview.png` and README screenshots use only original project branding and Capability Settings UI imagery. Historical `docs/media/eve-*` files remain unofficial fan references and are not used in the hero or release archives (see `LICENSE` and `NOTICE.md`).
