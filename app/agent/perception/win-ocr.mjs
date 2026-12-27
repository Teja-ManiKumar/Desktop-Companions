import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const OCR_SCRIPT = `
$ImgPath = $env:DC_OCR_PATH
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImgPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$sw.Stop()
$lines = @()
foreach ($line in $result.Lines) {
  $words = @()
  foreach ($w in $line.Words) {
    $r = $w.BoundingRect
    $words += [pscustomobject]@{ text=$w.Text; x=[math]::Round($r.X,1); y=[math]::Round($r.Y,1); w=[math]::Round($r.Width,1); h=[math]::Round($r.Height,1) }
  }
  $lines += [pscustomobject]@{ text=$line.Text; words=$words }
}
[pscustomobject]@{
  ms = [math]::Round($sw.Elapsed.TotalMilliseconds, 1)
  lang = $engine.RecognizerLanguage.LanguageTag
  text = $result.Text
  lines = $lines
} | ConvertTo-Json -Depth 5 -Compress
`;

/**
 * Lightweight zero-download Windows Native OCR (Windows.Media.Ocr.OcrEngine).
 * Runs ~200-300 ms on CPU (~200x faster than local Qwen3-VL ViT encode).
 * All extracted text is explicitly marked `untrusted: true`.
 */
export function createWindowsOcr({ platform = process.platform, runner = null } = {}) {
  async function recognizeFile(imagePath) {
    if (platform !== "win32") {
      return { ok: false, reason: "unsupported-platform", untrusted: true, lines: [] };
    }
    if (typeof imagePath !== "string" || !imagePath.trim()) {
      return { ok: false, reason: "invalid-image-path", untrusted: true, lines: [] };
    }
    try {
      if (runner) {
        const res = await runner(imagePath);
        return { ok: true, untrusted: true, ...res };
      }
      // Pass path safely via environment variable — never string-interpolate untrusted paths into PowerShell!
      const { stdout } = await execFileAsync(
        "powershell",
        ["-NoProfile", "-Command", OCR_SCRIPT],
        { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: { ...process.env, DC_OCR_PATH: imagePath } },
      );
      const parsed = JSON.parse(stdout.trim());
      return { ok: true, untrusted: true, ...parsed };
    } catch (err) {
      return { ok: false, reason: err?.message ?? String(err), untrusted: true, lines: [] };
    }
  }

  return { supported: platform === "win32", recognizeFile };
}
