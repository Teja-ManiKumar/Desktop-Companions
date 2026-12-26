# Desktop Companions Architecture

Desktop Companions keeps a single core Electron + Three.js application with independently configurable, lazy-loaded subsystems.

## Layered Architecture

```mermaid
flowchart TB
  subgraph Core["Core App (Classic Default — 0 AI)"]
    Overlay["3D Overlay (Three.js + WebGL)"]
    Lib["Companion Library & GLB Assets"]
    Tray["Tray & Shortcuts (Alt+Shift+Space / Ctrl+Alt+Shift+X)"]
  end

  subgraph Control["Capability & Settings Layer"]
    Settings["Capability Settings UI (4-tab, Sandboxed, 5-field IPC Guard)"]
    CapMgr["Capability Manager (Per-Character Isolation, Serialized Lifecycle)"]
    Host["Runtime Host (Lazy Subsystems)"]
  end

  subgraph Optional["Optional Subsystems (Lazy-Loaded)"]
    Life["Artificial Life Engine (Utility AI, No LLM)"]
    Tier0["Tier 0 Deterministic Runner + Standalone Goals SQLite"]
    Mem["8-Type Memory SQLite (Instance-Owned, Sticky Taint)"]
    Voice["Voice Worker (Whisper Tiny / Windows SAPI)"]
    LLM["Tier 1/2 Local LLM Client (Ollama qwen3 / qwen3-vl-instruct)"]
    Cloud["Tier 3/4 Adapters (BYOK Cloud Realtime / Optional MEG)"]
  end

  subgraph Boundary["Trusted Safety Boundary"]
    Sup["Fail-Closed Safety Supervisor + ExecutionContext"]
    Coord["Coordinator Pair (Private Supervisor Token Lease)"]
    Router["Execution Router (deterministic -> uia -> browser_dom -> win32 -> vision)"]
    Win32["Win32 SendInput + UIA + Windows Native OCR"]
  end

  Overlay <--> Host
  Tray --> Settings --> CapMgr --> Host
  Host --> Life
  Host --> Tier0
  Host --> Mem
  Host --> Voice
  Host --> LLM
  Host --> Cloud
  Tier0 --> Router
  LLM --> Sup
  Cloud --> Sup
  Router --> Sup --> Coord --> Win32
```

## Perception Escalation Ladder

Expensive vision models are **never** polled continuously. Perception escalates only when faster layers cannot satisfy the task:

```mermaid
flowchart LR
  A["1. OS / Env Events (~0 ms)"] --> B["2. UI Automation (~28 ms)"]
  B --> C["3. Scoped Browser DOM"]
  C --> D["4. Windows Native OCR (~223 ms)"]
  D --> E["5. Local VLM (qwen3-vl:2b-instruct, rare/on-demand)"]
  E --> F["6. Optional Cloud Multimodal (explicit BYOK consent)"]
```

## Capability Lifecycle State Machine

Every optional capability supports `disabled → starting → enabled → suspended → stopping → disabled` (or `error`) with generation-token cancellation, cycle detection, transitive reverse-dependency suspension, and explicit permission revocation on **Restore Classic** and **Emergency Stop**.

## Process & Trust Boundaries

- **Main process (trusted):** `app/companions.mjs`, `runtime-host.mjs`, `control-service.mjs`, `supervisor.mjs`, `goals-store.mjs`, `memory/store.mjs`, `koffi` native bindings.
- **Renderer processes (untrusted, sandboxed):** `overlay.html`, `library/index.html`, `settings/index.html` (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP).
- **External inputs (untrusted):** UIA labels, OCR output, browser DOM, model outputs, memory records derived from external sources.
- **Default isolation:** `computer-control` disabled, `allowedApps: []`, `executionMode: "guide"`, vision-grounded clicks disabled.
