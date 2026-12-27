import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createObservationBinding } from "./coordinates.mjs";
import { filterUiaTree } from "../../safety/privacy.mjs";

const execFileAsync = promisify(execFile);

function tagUntrustedWindow(win) {
  return {
    hwnd: String(win.hwnd ?? ""),
    pid: Number(win.pid ?? 0),
    processName: String(win.processName ?? ""),
    title: String(win.title ?? ""),
    bounds: win.bounds ?? null,
    untrusted: true,
  };
}

function tagUntrustedElement(el) {
  const isPassword = Boolean(el.isPassword) || String(el.role ?? "").toLowerCase().includes("password");
  return {
    role: String(el.role ?? "Unknown"),
    name: String(el.name ?? ""),
    value: isPassword ? "[REDACTED]" : (el.value !== undefined && el.value !== null ? String(el.value) : ""),
    enabled: Boolean(el.enabled),
    bounds: el.bounds ?? null,
    patterns: Array.isArray(el.patterns) ? [...el.patterns] : [],
    untrusted: true,
    ...(isPassword ? { isPassword: true } : {}),
  };
}

async function createWindowsPowerShellProvider() {
  async function listWindows() {
    const ps = `
$wins = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
  [pscustomobject]@{
    hwnd = [string]$_.MainWindowHandle
    pid = $_.Id
    processName = "$($_.ProcessName).exe"
    title = $_.MainWindowTitle
  }
}
$wins | ConvertTo-Json -Compress
`;
    const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", ps], { timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const text = stdout.trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  async function inspectWindow(win) {
    const pid = Number(win?.pid ?? 0);
    if (!Number.isInteger(pid) || pid <= 0) return [];
    const hwndCond = win?.hwnd && /^\d+$/.test(String(win.hwnd))
      ? `$el = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new(${win.hwnd}))`
      : `$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, ${pid}); $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)`;
    const ps = `
Add-Type -AssemblyName UIAutomationClient
$root = [System.Windows.Automation.AutomationElement]::RootElement
${hwndCond}
if (-not $el) { Write-Output "[]"; exit 0 }
$all = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$out = @()
$max = [Math]::Min($all.Count, 80)
for ($i = 0; $i -lt $max; $i++) {
  $c = $all.Item($i).Current
  $r = $c.BoundingRectangle
  $out += [pscustomobject]@{
    role = $c.ControlType.ProgrammaticName.Replace("ControlType.", "")
    name = $c.Name
    value = ""
    isPassword = [bool]$c.IsPassword
    enabled = $c.IsEnabled
    bounds = if ([double]::IsInfinity($r.X)) { $null } else { @{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height } }
  }
}
$out | ConvertTo-Json -Compress
`;
    const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", ps], { timeout: 6000, windowsHide: true });
    const text = stdout.trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  return { listWindows, inspectWindow };
}

/**
 * Accessibility-first perception adapter. Every window title, element label,
 * and value is explicitly marked `untrusted: true` and bound with an
 * observationId so stale targets fail closed.
 */
export function createUiaPerception({
  platform = process.platform,
  provider = null,
  clock = () => Date.now(),
} = {}) {
  let resolvedProvider = provider;

  async function ensureProvider() {
    if (platform !== "win32") return null;
    if (!resolvedProvider) {
      resolvedProvider = await createWindowsPowerShellProvider();
    }
    return resolvedProvider;
  }

  async function listWindows() {
    const p = await ensureProvider();
    if (!p) return [];
    const rows = await p.listWindows();
    return rows.map(tagUntrustedWindow);
  }

  async function inspectWindow(targetWindow) {
    const p = await ensureProvider();
    if (!p) return { ok: false, reason: "unsupported-platform", elements: [] };
    try {
      const raw = await p.inspectWindow(targetWindow);
      const filtered = typeof filterUiaTree === "function" ? filterUiaTree(raw) : raw;
      const elements = (Array.isArray(filtered) ? filtered : []).map(tagUntrustedElement);
      const binding = createObservationBinding({
        observationId: randomUUID(),
        ts: clock(),
        window: targetWindow,
      });
      return { ok: true, binding, window: tagUntrustedWindow(targetWindow), elements };
    } catch (err) {
      return { ok: false, reason: err?.message ?? String(err), elements: [] };
    }
  }

  return { listWindows, inspectWindow, supported: platform === "win32" };
}
