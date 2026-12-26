import path from "path";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import type { Logger } from "../RemoteLogger";
import type { OcrLineBox } from "./pixel-analysis";

interface OcrResponse {
  ready?: boolean;
  lang?: string;
  ok?: boolean;
  lines?: OcrLineBox[];
  error?: string;
}

interface PendingRequest {
  resolve: (lines: OcrLineBox[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 4000;
const STARTUP_TIMEOUT_MS = 8000;
const TRANSIENT_COOLDOWN_MS = 5000;
const PERMANENT_COOLDOWN_MS = 10 * 60 * 1000;

function getPowerShellExePath(): string {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  return path.join(
    sysRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

/**
 * Inline Windows PowerShell 5.1 WinRT OCR loop.
 * Uses pure RAM (InMemoryRandomAccessStream + BitmapDecoder + Windows.Media.Ocr.OcrEngine)
 * over a binary length-prefixed stdin stream, taking ~25-40ms per cropped frame with zero
 * disk writes and zero bundled OCR model weights.
 */
const WINRT_OCR_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function Escape-JsonString([string]$s) {
  if ($null -eq $s) { return '' }
  $sb = New-Object System.Text.StringBuilder ($s.Length + 8)
  for ($i = 0; $i -lt $s.Length; $i++) {
    $c = $s[$i]
    $code = [int]$c
    if ($c -eq '"') { $null = $sb.Append('\\"') }
    elseif ($c -eq '\\') { $null = $sb.Append('\\\\') }
    elseif ($code -eq 8) { $null = $sb.Append('\\b') }
    elseif ($code -eq 12) { $null = $sb.Append('\\f') }
    elseif ($code -eq 10) { $null = $sb.Append('\\n') }
    elseif ($code -eq 13) { $null = $sb.Append('\\r') }
    elseif ($code -eq 9) { $null = $sb.Append('\\t') }
    elseif ($code -lt 32) { $null = $sb.AppendFormat('\\u{0:x4}', $code) }
    else { $null = $sb.Append($c) }
  }
  return $sb.ToString()
}

$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

$ocrEngine = $null
try {
  $lang = [Windows.Globalization.Language]::new('en-US')
  $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
} catch {}
if (-not $ocrEngine) {
  $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if (-not $ocrEngine) {
  [Console]::Out.WriteLine('{"ready":false,"error":"Windows OCR engine unavailable"}')
  [Console]::Out.Flush()
  exit 1
}

$langTag = Escape-JsonString $ocrEngine.RecognizerLanguage.LanguageTag
[Console]::Out.WriteLine(('{"ready":true,"lang":"' + $langTag + '"}'))
[Console]::Out.Flush()

$stdin = [Console]::OpenStandardInput()
$lenBuf = New-Object byte[] 4

function Read-Exact([System.IO.Stream]$stream, [byte[]]$buffer, [int]$count) {
  $offset = 0
  while ($offset -lt $count) {
    $read = $stream.Read($buffer, $offset, $count - $offset)
    if ($read -le 0) { return $false }
    $offset += $read
  }
  return $true
}

while ($true) {
  if (-not (Read-Exact $stdin $lenBuf 4)) { break }
  $byteLen = [BitConverter]::ToInt32($lenBuf, 0)
  if ($byteLen -le 0 -or $byteLen -gt 67108864) { break }

  $imgBytes = New-Object byte[] $byteLen
  if (-not (Read-Exact $stdin $imgBytes $byteLen)) { break }

  $mem = $null
  $dw = $null
  $sb = $null
  try {
    $mem = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $dw = [Windows.Storage.Streams.DataWriter]::new($mem)
    $dw.WriteBytes($imgBytes)
    $null = Await-WinRt ($dw.StoreAsync()) ([UInt32])
    $mem.Seek(0)
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($mem)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await-WinRt ($ocrEngine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])

    $json = New-Object System.Text.StringBuilder
    $null = $json.Append('{"ok":true,"lines":[')
    $firstLine = $true
    foreach ($line in $res.Lines) {
      $words = @($line.Words)
      if ($words.Count -eq 0) { continue }
      $minX = [double]::MaxValue
      $minY = [double]::MaxValue
      $maxX = 0.0
      $maxY = 0.0
      foreach ($w in $words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        $rx = $r.X + $r.Width
        $ry = $r.Y + $r.Height
        if ($rx -gt $maxX) { $maxX = $rx }
        if ($ry -gt $maxY) { $maxY = $ry }
      }
      if (-not $firstLine) { $null = $json.Append(',') }
      $firstLine = $false
      $escaped = Escape-JsonString $line.Text
      $ix = [int][Math]::Round($minX)
      $iy = [int][Math]::Round($minY)
      $iw = [int][Math]::Round($maxX - $minX)
      $ih = [int][Math]::Round($maxY - $minY)
      $null = $json.Append('{"text":"').Append($escaped).Append('","x":').Append($ix).Append(',"y":').Append($iy).Append(',"width":').Append($iw).Append(',"height":').Append($ih).Append('}')
    }
    $null = $json.Append(']}')
    [Console]::Out.WriteLine($json.ToString())
    [Console]::Out.Flush()
  } catch {
    $errMsg = Escape-JsonString ($_.Exception.Message -replace '[\\r\\n]+', ' ')
    [Console]::Out.WriteLine(('{"ok":false,"error":"' + $errMsg + '"}'))
    [Console]::Out.Flush()
  } finally {
    if ($sb) { $sb.Dispose() }
    if ($dw) { $dw.Dispose() }
    if ($mem) { $mem.Dispose() }
  }
}
`;

export class WinOcrWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private startPromise: Promise<void> | null = null;
  private pending: PendingRequest | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private isReady = false;
  private cooldownUntil = 0;
  private permanentError: string | null = null;

  constructor(private readonly logger: Logger) {}

  get isRunning(): boolean {
    return this.proc !== null && !this.proc.killed;
  }

  get isPermanentlyUnavailable(): boolean {
    return this.permanentError !== null && Date.now() < this.cooldownUntil;
  }

  resetBackoff(): void {
    this.cooldownUntil = 0;
    this.permanentError = null;
  }

  async recognize(bmpBuffer: Buffer): Promise<OcrLineBox[]> {
    if (process.platform !== "win32") {
      throw new Error("Expedition OCR is currently supported on Windows only.");
    }
    await this.ensureStarted();

    if (!this.proc || !this.isReady) {
      throw new Error("Windows OCR worker is not ready.");
    }
    if (this.pending) {
      throw new Error("OCR worker already busy.");
    }

    return await new Promise<OcrLineBox[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.logger.write("warn [ExpeditionOCR] Timed out waiting for OCR; restarting worker.");
        this.stop();
        reject(new Error("OCR timed out"));
      }, REQUEST_TIMEOUT_MS);

      this.pending = { resolve, reject, timer };

      const header = Buffer.allocUnsafe(4);
      header.writeInt32LE(bmpBuffer.length, 0);
      try {
        this.proc!.stdin.write(header);
        this.proc!.stdin.write(bmpBuffer);
      } catch (err) {
        clearTimeout(timer);
        this.pending = null;
        this.stop();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  stop(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    if (this.readyReject) {
      const rej = this.readyReject;
      this.readyReject = null;
      this.readyResolve = null;
      rej(new Error("OCR worker stopped"));
    }
    if (this.pending) {
      clearTimeout(this.pending.timer);
      const pend = this.pending;
      this.pending = null;
      pend.reject(new Error("OCR worker stopped"));
    }

    const proc = this.proc;
    this.proc = null;
    this.startPromise = null;
    this.isReady = false;

    if (proc && !proc.killed) {
      try {
        const sentinel = Buffer.alloc(4, 0);
        proc.stdin.end(sentinel);
      } catch {
        // ignore pipe write errors during shutdown
      }
      setTimeout(() => {
        if (!proc.killed) {
          try {
            proc.kill();
          } catch {
            // ignore
          }
        }
      }, 300);
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.isReady && this.proc && !this.proc.killed) return;
    if (this.startPromise) {
      await this.startPromise;
      return;
    }

    // Back off after startup failures (longer backoff when Windows OCR language is missing)
    if (Date.now() < this.cooldownUntil) {
      throw new Error(
        this.permanentError ??
          "Windows OCR initialization recently failed; cooling down.",
      );
    }

    this.startPromise = new Promise<void>((resolve, reject) => {
      const encoded = Buffer.from(WINRT_OCR_PS_SCRIPT, "utf16le").toString(
        "base64",
      );
      const proc = spawn(
        getPowerShellExePath(),
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          encoded,
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );

      this.proc = proc;
      this.isReady = false;
      this.readyResolve = resolve;
      this.readyReject = reject;

      // Prevent EPIPE on stdin write/end during process exit from becoming uncaughtException
      proc.stdin.on("error", () => {});

      // Keep stdout framing strictly isolated per child process instance
      let procStdoutBuf = "";

      this.readyTimer = setTimeout(() => {
        if (this.proc !== proc) return;
        this.cooldownUntil = Date.now() + TRANSIENT_COOLDOWN_MS;
        this.logger.write("error [ExpeditionOCR] Worker startup timed out.");
        this.stop();
      }, STARTUP_TIMEOUT_MS);

      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        if (this.proc !== proc) return;
        procStdoutBuf += chunk;
        let newlineIdx = procStdoutBuf.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = procStdoutBuf.slice(0, newlineIdx).trim();
          procStdoutBuf = procStdoutBuf.slice(newlineIdx + 1);
          if (line.startsWith("{")) {
            this.handleJsonLine(proc, line);
          }
          newlineIdx = procStdoutBuf.indexOf("\n");
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => {
        if (this.proc !== proc) return;
        const msg = chunk.trim();
        if (msg) {
          this.logger.write(`warn [ExpeditionOCR] stderr: ${msg.slice(0, 300)}`);
        }
      });

      proc.on("error", (err) => {
        if (this.proc !== proc) return;
        this.cooldownUntil = Date.now() + TRANSIENT_COOLDOWN_MS;
        this.logger.write(`error [ExpeditionOCR] Spawn failed: ${err.message}`);
        this.handleProcessExit(proc, err);
      });

      proc.on("exit", (code) => {
        if (this.proc !== proc) return;
        this.handleProcessExit(
          proc,
          new Error(`OCR worker exited with code ${code ?? "null"}`),
        );
      });
    });

    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private handleJsonLine(
    proc: ChildProcessWithoutNullStreams,
    line: string,
  ): void {
    if (this.proc !== proc) return;
    let msg: OcrResponse;
    try {
      msg = JSON.parse(line) as OcrResponse;
    } catch {
      return;
    }

    if (!this.isReady && typeof msg.ready === "boolean") {
      if (this.readyTimer) {
        clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      if (msg.ready) {
        this.isReady = true;
        this.permanentError = null;
        this.cooldownUntil = 0;
        this.logger.write(
          `info [ExpeditionOCR] Windows OCR ready (${msg.lang ?? "default"})`,
        );
        const res = this.readyResolve;
        this.readyResolve = null;
        this.readyReject = null;
        res?.();
      } else {
        const errMsg = msg.error ?? "Windows OCR unavailable";
        this.permanentError = errMsg;
        this.cooldownUntil = Date.now() + PERMANENT_COOLDOWN_MS;
        const err = new Error(errMsg);
        const rej = this.readyReject;
        this.readyResolve = null;
        this.readyReject = null;
        this.stop();
        rej?.(err);
      }
      return;
    }

    if (this.pending) {
      const pend = this.pending;
      this.pending = null;
      clearTimeout(pend.timer);
      if (msg.ok && Array.isArray(msg.lines)) {
        pend.resolve(msg.lines);
      } else {
        pend.reject(new Error(msg.error ?? "OCR recognition failed"));
      }
    }
  }

  private handleProcessExit(
    proc: ChildProcessWithoutNullStreams,
    err: Error,
  ): void {
    if (this.proc !== proc) return;
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.proc = null;
    this.isReady = false;

    if (this.readyReject) {
      const rej = this.readyReject;
      this.readyResolve = null;
      this.readyReject = null;
      rej(err);
    }
    if (this.pending) {
      clearTimeout(this.pending.timer);
      const pend = this.pending;
      this.pending = null;
      pend.reject(err);
    }
  }
}
