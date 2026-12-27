import path from "path";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import type { Logger } from "../RemoteLogger";

export interface CursorPoint {
  x: number;
  y: number;
}

interface CursorResponse {
  ready?: boolean;
  ok?: boolean;
  x?: number;
  y?: number;
  error?: string;
}

interface PendingCursorRequest {
  resolve: (res: CursorResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 2000;
const STARTUP_TIMEOUT_MS = 8000;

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
 * Persistent hidden PowerShell 5.1 cursor & keyboard worker using Win32 user32.dll via Add-Type.
 * Calls SetProcessDpiAwarenessContext(-4) (Per-Monitor V2, fallback SetProcessDPIAware)
 * so GetCursorPos / SetCursorPos / SendInput operate in physical pixels matching game bounds.
 */
const WIN_CURSOR_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class EE2CursorApi {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public InputUnion U;
  }

  private const uint INPUT_MOUSE = 0;
  private const uint INPUT_KEYBOARD = 1;
  private const uint MOUSEEVENTF_MOVE = 0x0001;
  private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const int SM_XVIRTUALSCREEN = 76;
  private const int SM_YVIRTUALSCREEN = 77;
  private const int SM_CXVIRTUALSCREEN = 78;
  private const int SM_CYVIRTUALSCREEN = 79;
  private const ushort VK_LCONTROL = 0xA2;
  private const ushort VK_C = 0x43;

  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT lpPoint);

  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);

  [DllImport("user32.dll")]
  private static extern int GetSystemMetrics(int nIndex);

  [DllImport("user32.dll")]
  private static extern uint MapVirtualKey(uint uCode, uint uMapType);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static void InitDpi() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

  public static bool MoveTo(int x, int y) {
    bool ok = SetCursorPos(x, y);
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN) - 1);
    int vh = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN) - 1);
    int nx = (int)Math.Round(((double)(x - vx) * 65535.0) / vw);
    int ny = (int)Math.Round(((double)(y - vy) * 65535.0) / vh);
    nx = Math.Max(0, Math.Min(65535, nx));
    ny = Math.Max(0, Math.Min(65535, ny));

    INPUT[] inputs = new INPUT[2];
    inputs[0].type = INPUT_MOUSE;
    inputs[0].U.mi.dx = nx;
    inputs[0].U.mi.dy = ny;
    inputs[0].U.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

    inputs[1].type = INPUT_MOUSE;
    inputs[1].U.mi.dx = 0;
    inputs[1].U.mi.dy = 0;
    inputs[1].U.mi.dwFlags = MOUSEEVENTF_MOVE;

    SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    SetCursorPos(x, y);
    return ok;
  }

  private static uint SendKey(ushort vk, bool keyUp) {
    ushort scan = (ushort)MapVirtualKey(vk, 0);
    INPUT[] input = new INPUT[1];
    input[0].type = INPUT_KEYBOARD;
    input[0].U.ki.wVk = vk;
    input[0].U.ki.wScan = scan;
    input[0].U.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
    return SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void CopyItem() {
    SendKey(VK_LCONTROL, false);
    Thread.Sleep(25);
    SendKey(VK_C, false);
    Thread.Sleep(18);
    SendKey(VK_C, true);
    Thread.Sleep(14);
    SendKey(VK_LCONTROL, true);
  }

  public static void ReleaseModifiers() {
    SendKey(VK_C, true);
    SendKey(VK_LCONTROL, true);
  }
}
"@

[EE2CursorApi]::InitDpi()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

$stdin = [Console]::In
while ($true) {
  $line = $stdin.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if ($trimmed.Length -eq 0) { continue }
  try {
    if ($trimmed -eq 'quit') { break }
    if ($trimmed -eq 'get') {
      $pt = New-Object EE2CursorApi+POINT
      $ok = [EE2CursorApi]::GetCursorPos([ref]$pt)
      if ($ok) {
        [Console]::Out.WriteLine(('{"ok":true,"x":' + $pt.X + ',"y":' + $pt.Y + '}'))
      } else {
        [Console]::Out.WriteLine('{"ok":false,"error":"GetCursorPos failed"}')
      }
      [Console]::Out.Flush()
    } elseif ($trimmed.StartsWith('set ')) {
      $parts = $trimmed.Split(' ')
      $tx = [int]$parts[1]
      $ty = [int]$parts[2]
      $ok = [EE2CursorApi]::MoveTo($tx, $ty)
      if ($ok) {
        [Console]::Out.WriteLine(('{"ok":true,"x":' + $tx + ',"y":' + $ty + '}'))
      } else {
        [Console]::Out.WriteLine('{"ok":false,"error":"MoveTo failed"}')
      }
      [Console]::Out.Flush()
    } elseif ($trimmed -eq 'copy') {
      [EE2CursorApi]::CopyItem()
      [Console]::Out.WriteLine('{"ok":true}')
      [Console]::Out.Flush()
    } elseif ($trimmed -eq 'release') {
      [EE2CursorApi]::ReleaseModifiers()
      [Console]::Out.WriteLine('{"ok":true}')
      [Console]::Out.Flush()
    } else {
      [Console]::Out.WriteLine('{"ok":false,"error":"Unknown command"}')
      [Console]::Out.Flush()
    }
  } catch {
    $msg = ($_.Exception.Message -replace '[\\r\\n"]+', ' ')
    [Console]::Out.WriteLine(('{"ok":false,"error":"' + $msg + '"}'))
    [Console]::Out.Flush()
  }
}
`;

export class WinCursorWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private startPromise: Promise<void> | null = null;
  private pending: PendingCursorRequest | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private isReady = false;

  constructor(private readonly logger: Logger) {}

  async getPos(): Promise<CursorPoint> {
    const res = await this.sendCommand("get");
    if (!res.ok || typeof res.x !== "number" || typeof res.y !== "number") {
      throw new Error(res.error ?? "Failed to read cursor position");
    }
    return { x: res.x, y: res.y };
  }

  async setPos(x: number, y: number): Promise<void> {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const res = await this.sendCommand(`set ${rx} ${ry}`);
    if (!res.ok) {
      throw new Error(res.error ?? "Failed to move cursor");
    }
  }

  async copyItem(): Promise<void> {
    const res = await this.sendCommand("copy");
    if (!res.ok) {
      throw new Error(res.error ?? "Failed to send Ctrl+C");
    }
  }

  async releaseModifiers(): Promise<void> {
    const res = await this.sendCommand("release");
    if (!res.ok) {
      throw new Error(res.error ?? "Failed to release modifiers");
    }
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
      rej(new Error("Cursor worker stopped"));
    }
    if (this.pending) {
      clearTimeout(this.pending.timer);
      const pend = this.pending;
      this.pending = null;
      pend.reject(new Error("Cursor worker stopped"));
    }

    const proc = this.proc;
    this.proc = null;
    this.startPromise = null;
    this.isReady = false;

    if (proc && !proc.killed) {
      try {
        proc.stdin.write("quit\n");
        proc.stdin.end();
      } catch {
        // ignore pipe write errors on shutdown
      }
      setTimeout(() => {
        if (!proc.killed) {
          try {
            proc.kill();
          } catch {
            // ignore
          }
        }
      }, 250);
    }
  }

  private async sendCommand(cmd: string): Promise<CursorResponse> {
    if (process.platform !== "win32") {
      throw new Error("Stash snapshot cursor control is supported on Windows only.");
    }
    await this.ensureStarted();

    if (!this.proc || !this.isReady) {
      throw new Error("Windows cursor worker is not ready.");
    }
    if (this.pending) {
      throw new Error("Cursor worker already busy.");
    }

    return await new Promise<CursorResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.logger.write("warn [StashScanner] Cursor worker timed out; restarting.");
        this.stop();
        reject(new Error("Cursor command timed out"));
      }, REQUEST_TIMEOUT_MS);

      this.pending = { resolve, reject, timer };
      try {
        this.proc!.stdin.write(`${cmd}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending = null;
        this.stop();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async ensureStarted(): Promise<void> {
    if (this.isReady && this.proc && !this.proc.killed) return;
    if (this.startPromise) {
      await this.startPromise;
      return;
    }

    this.startPromise = new Promise<void>((resolve, reject) => {
      const encoded = Buffer.from(WIN_CURSOR_PS_SCRIPT, "utf16le").toString(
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

      proc.stdin.on("error", () => {});

      let stdoutBuf = "";

      this.readyTimer = setTimeout(() => {
        if (this.proc !== proc) return;
        this.logger.write("error [StashScanner] Cursor worker startup timed out.");
        this.stop();
      }, STARTUP_TIMEOUT_MS);

      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        if (this.proc !== proc) return;
        stdoutBuf += chunk;
        let nl = stdoutBuf.indexOf("\n");
        while (nl !== -1) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line.startsWith("{")) {
            this.handleJsonLine(proc, line);
          }
          nl = stdoutBuf.indexOf("\n");
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => {
        if (this.proc !== proc) return;
        const msg = chunk.trim();
        if (msg) {
          this.logger.write(`warn [StashScanner] cursor stderr: ${msg.slice(0, 300)}`);
        }
      });

      proc.on("error", (err) => {
        if (this.proc !== proc) return;
        this.logger.write(`error [StashScanner] cursor spawn failed: ${err.message}`);
        this.handleExit(proc, err);
      });

      proc.on("exit", (code) => {
        if (this.proc !== proc) return;
        this.handleExit(
          proc,
          new Error(`Cursor worker exited with code ${code ?? "null"}`),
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
    let msg: CursorResponse;
    try {
      msg = JSON.parse(line) as CursorResponse;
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
        const res = this.readyResolve;
        this.readyResolve = null;
        this.readyReject = null;
        res?.();
      } else {
        const rej = this.readyReject;
        this.readyResolve = null;
        this.readyReject = null;
        this.stop();
        rej?.(new Error(msg.error ?? "Cursor worker failed to initialize"));
      }
      return;
    }

    if (this.pending) {
      const pend = this.pending;
      this.pending = null;
      clearTimeout(pend.timer);
      pend.resolve(msg);
    }
  }

  private handleExit(proc: ChildProcessWithoutNullStreams, err: Error): void {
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
