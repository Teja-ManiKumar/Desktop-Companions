# Security Policy & Model

## Core Security Boundaries

Desktop Companions treats **models, webpages, accessibility trees, OCR text, screenshots, memory entries, plugin outputs, and renderer IPC** as untrusted inputs.

- **Default Safe State**: Classic mode is the default (`0/13` optional capabilities active). Computer control is **disabled by default** with an **empty application allowlist (`[]`)**. Vision-grounded OS clicks are **disabled**.
- **Independent Safety Supervisor (`app/safety/supervisor.mjs`)**: Every privileged action requires a validated task-scoped `ExecutionContext` (`companionInstanceId`, `taskId`, `capabilityId`, `permissionVersion`, `executionMode`, `inputLeaseId`, `deadline`, `scope`).
- **Trusted Lease Isolation (`app/agent/coordinator.mjs`)**: `createCoordinatorPair()` separates the untrusted `coordinator` face (cannot read `leaseId` or clear quarantine) from the private `supervisor` token. Unexpected throws in `control-service.mjs` quarantine unsettled leases fail-closed.
- **IPC Hardening (`app/safety/ipc-guard.mjs`)**: Every Settings IPC channel validates sender ID, non-destroyed main frame, origin allowlist, channel allowlist, and strict payload schema. Renderer windows run with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP (`default-src 'none'`), and navigation/popup denial.
- **Native Win32 Guardrails (`app/agent/actions/platform/win32.mjs`)**: Fails closed unless token inspection proves `TokenIsElevated === 0` and integrity ≤ Medium; requires full `hwnd` + `pid` + `processName` binding; rejects unsafe ASCII control chars and oversized strings (`> 4096`); releases held inputs and confirms OS return before clearing state.
- **Memory & Prompt-Injection Defense**: Untrusted sources carry sticky taint and low confidence caps (`0.4`); retrieved notes are placed outside `role: "system"` inside escaped `<UNTRUSTED_NOTES>` delimiters. Password UIA nodes are stripped via `filterUiaTree()`.
- **Archive & Installer Integrity (`app/capabilities/installer.mjs`)**: `dc-pack-v1` derives entries strictly from an immutable snapshot of hashed/signed bytes, rejects caller-supplied `entries`, enforces strict base64, and blocks zip-slip, Windows trailing dots/spaces, ADS colons (`:`), and reserved device names.
- **No Secret Leakage**: Audit logs and SQLite stores redact sensitive patterns; optional BYOK cloud adapters hold keys only in memory during active sessions and zero them on close. *(Note: no automated redaction is guaranteed to catch every arbitrary secret format.)*
- **Licensing Safety**: `piper-tts` (`1.4.2`) is `GPL-3.0-or-later` and is **never** bundled in this `UNLICENSED` distribution.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories on the repository (`Teja-ManiKumar/Desktop-Companions`). Do **not** include personal credentials, API keys, or private screenshots in public issues.

Supported security scope: latest `feat/living-companion` beta (`v0.4.0-beta.2`) and `main`.
