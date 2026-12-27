import { uIOhook, UiohookKey } from "uiohook-napi";
import type {
  ExpeditionHostConfig,
  ExpeditionOcrRow,
  ExpeditionScanResult,
} from "../../../ipc/types";
import type { Logger } from "../RemoteLogger";
import type { ServerEvents } from "../server";
import type { GameWindow } from "../windowing/GameWindow";
import type { OverlayWindow } from "../windowing/OverlayWindow";
import {
  analyzeParchmentCrop,
  computeCaptureRect,
  computeInteriorStripHash,
  cropBgraWithHash,
  detectLeftPillarboxOffset,
  detectRowGildedTiles,
  downscaleBgraIfNeeded,
  encodeTopDownBgraBmp,
  estimatePanelLayout,
  findParchmentRightEdge,
  hasDarkTooltipOcclusion,
  hasParchmentPanel,
  hasRuneshapeBookStructure,
  isLineOnParchment,
  type OcrLineBox,
} from "./pixel-analysis";
import { WinOcrWorker } from "./WinOcrWorker";

const DEFAULT_POLL_MS = 350;
const MIN_POLL_MS = 200;
const MAX_POLL_MS = 2000;
const PRE_GATE_LOG_INTERVAL_MS = 10_000;
const INTERACTION_DEBOUNCE_MS = 150;
const OPEN_SETTLE_DELAY_MS = 140;
const CONFIRM_PASS_2_DELAY_MS = 130;
const CONFIRM_PASS_3_DELAY_MS = 120;

const INTERACTION_KEYS = new Set<number>([
  UiohookKey.Escape,
  UiohookKey.Space,
  UiohookKey.ArrowUp,
  UiohookKey.ArrowDown,
  UiohookKey.PageUp,
  UiohookKey.PageDown,
]);

interface LockedScanState {
  panelRightX: number;
  headerCenterY: number;
  rowPitch: number;
  rows: ExpeditionOcrRow[];
  signature: string;
  stripLeftCropX: number;
  stripRightCropX: number;
  stripTopCropY: number;
  stripBottomCropY: number;
  stripHash: number;
  rowCentersCropY: number[];
  rowPitchCropPx: number;
}

interface RecognizedFrame {
  boundsWidth: number;
  boundsHeight: number;
  croppedHash: number;
  panelRightX: number;
  headerCenterY: number;
  rowPitch: number;
  rows: ExpeditionOcrRow[];
  stripLeftCropX: number;
  stripRightCropX: number;
  stripTopCropY: number;
  stripBottomCropY: number;
  stripHash: number;
  rowCentersCropY: number[];
  rowPitchCropPx: number;
}

type RecognitionAttempt =
  | { ok: true; frame: RecognizedFrame }
  | { ok: false; closed?: boolean; allBlack?: boolean; error?: string };

export class ExpeditionScanner {
  private readonly ocr: WinOcrWorker;
  private config: ExpeditionHostConfig = {
    enabled: false,
    mode: "auto",
    pollIntervalMs: DEFAULT_POLL_MS,
    customRegion: null,
  };

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private dismissCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private scanning = false;
  private pendingManualScan = false;
  private lastHash: number | null = null;
  private lastNegativeHash: number | null = null;
  private lastPreGateLogAt = 0;
  private hasLoggedConfig = false;
  private lockedScan: LockedScanState | null = null;
  private interactionDirty = false;
  private lastInteractionAt = 0;
  private wasPanelOpen = false;
  private reportedUnavailable = false;

  private readonly onKeydown = (e: { keycode: number }) => {
    if (this.wasPanelOpen && INTERACTION_KEYS.has(e.keycode)) {
      this.markInteraction();
    }
    if (e.keycode === UiohookKey.Escape) {
      this.scheduleHotkeyDismissCheck();
    }
  };

  private readonly onMousedown = () => {
    if (this.wasPanelOpen) {
      this.markInteraction();
    }
    this.scheduleHotkeyDismissCheck();
  };

  private readonly onMouseup = () => {
    if (this.wasPanelOpen) {
      this.markInteraction();
    }
  };

  private readonly onWheel = () => {
    if (this.wasPanelOpen) {
      this.markInteraction();
    }
  };

  constructor(
    private readonly logger: Logger,
    private readonly server: ServerEvents,
    private readonly poeWindow: GameWindow,
    private readonly overlay: OverlayWindow,
  ) {
    this.ocr = new WinOcrWorker(logger);

    uIOhook.on("keydown", this.onKeydown);
    uIOhook.on("mousedown", this.onMousedown);
    uIOhook.on("mouseup", this.onMouseup);
    uIOhook.on("wheel", this.onWheel);

    this.poeWindow.on("active-change", (isActive) => {
      if (!isActive) {
        this.stopPolling();
        this.lastNegativeHash = null;
        if (this.wasPanelOpen) {
          this.emitClosed(false);
        }
      } else {
        this.syncPolling();
      }
    });

    this.server.onEventAnyClient("CLIENT->MAIN::expedition-scan", (e) => {
      if (e.action === "clear") {
        this.lastHash = null;
        this.lastNegativeHash = null;
        this.emitClosed(false);
      } else if (e.action === "scan") {
        void this.scanOnce(true);
      }
    });
  }

  updateConfig(cfg: ExpeditionHostConfig | undefined): void {
    const rawPoll = cfg?.pollIntervalMs;
    const safePoll =
      typeof rawPoll === "number" && Number.isFinite(rawPoll)
        ? Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.round(rawPoll)))
        : DEFAULT_POLL_MS;
    const safeRegion =
      cfg?.customRegion &&
      Number.isFinite(cfg.customRegion.x) &&
      Number.isFinite(cfg.customRegion.y) &&
      Number.isFinite(cfg.customRegion.width) &&
      Number.isFinite(cfg.customRegion.height) &&
      cfg.customRegion.width > 0 &&
      cfg.customRegion.height > 0
        ? {
            x: Math.min(1, Math.max(0, cfg.customRegion.x)),
            y: Math.min(1, Math.max(0, cfg.customRegion.y)),
            width: Math.min(1, Math.max(0.05, cfg.customRegion.width)),
            height: Math.min(1, Math.max(0.05, cfg.customRegion.height)),
          }
        : null;

    const next: ExpeditionHostConfig = cfg
      ? {
          enabled: Boolean(cfg.enabled),
          mode: cfg.mode === "hotkey" ? "hotkey" : "auto",
          pollIntervalMs: safePoll,
          customRegion: safeRegion,
        }
      : {
          enabled: false,
          mode: "auto",
          pollIntervalMs: DEFAULT_POLL_MS,
          customRegion: null,
        };

    const regionChanged =
      JSON.stringify(this.config.customRegion) !==
      JSON.stringify(next.customRegion);
    const intervalChanged = this.config.pollIntervalMs !== next.pollIntervalMs;
    const modeChanged = this.config.mode !== next.mode;
    const enabledChanged = this.config.enabled !== next.enabled;

    const configChanged =
      !this.hasLoggedConfig ||
      regionChanged ||
      intervalChanged ||
      modeChanged ||
      enabledChanged;
    this.config = next;

    if (configChanged) {
      this.hasLoggedConfig = true;
      const regionStr = next.customRegion
        ? `${next.customRegion.x.toFixed(3)},${next.customRegion.y.toFixed(3)} ${next.customRegion.width.toFixed(3)}x${next.customRegion.height.toFixed(3)}`
        : "auto";
      this.logger.write(
        `info [Expedition] Config updated: enabled=${next.enabled} mode=${next.mode} poll=${next.pollIntervalMs}ms region=${regionStr}`,
      );
    }

    if (!next.enabled) {
      this.stopPolling();
      this.lastHash = null;
      this.lastNegativeHash = null;
      this.lockedScan = null;
      this.interactionDirty = false;
      this.reportedUnavailable = false;
      this.ocr.stop();
      if (this.wasPanelOpen) {
        this.emitClosed(false);
      }
      return;
    }

    if (enabledChanged) {
      this.reportedUnavailable = false;
      this.ocr.resetBackoff();
    }

    if (regionChanged || modeChanged || enabledChanged) {
      this.lastHash = null;
      this.lastNegativeHash = null;
      this.lockedScan = null;
      this.interactionDirty = false;
    }

    if (intervalChanged || modeChanged || enabledChanged) {
      this.stopPolling();
      this.syncPolling();
    }
  }

  async scanOnce(manual: boolean): Promise<void> {
    if (process.platform !== "win32") {
      if (manual) {
        this.emitResult({
          panelOpen: false,
          manual: true,
          panelRightX: 0.35,
          headerCenterY: 0.08,
          rowPitch: 0.044,
          rows: [],
          elapsedMs: 0,
          error: "Expedition OCR is supported on Windows only.",
        });
      }
      return;
    }
    if (!manual && (!this.config.enabled || !this.poeWindow.isActive || this.overlay.isInteractable)) {
      return;
    }
    if (!manual && this.ocr.isPermanentlyUnavailable) {
      return;
    }
    if (this.scanning) {
      if (manual) {
        this.pendingManualScan = true;
      }
      return;
    }

    if (manual) {
      this.ocr.resetBackoff();
    }

    const bounds = this.poeWindow.bounds;
    if (!bounds || bounds.width < 100 || bounds.height < 100) {
      if (manual) {
        const msg = `Game window bounds unavailable (${bounds?.width ?? 0}x${bounds?.height ?? 0}).`;
        this.logger.write(`warn [Expedition] ${msg}`);
        this.emitResult({
          panelOpen: false,
          manual: true,
          panelRightX: 0.35,
          headerCenterY: 0.08,
          rowPitch: 0.044,
          rows: [],
          elapsedMs: 0,
          error: msg,
        });
      } else {
        this.logPreGateThrottled(
          `warn [Expedition] Auto pre-gate skipped: invalid bounds (${bounds?.width ?? 0}x${bounds?.height ?? 0})`,
        );
      }
      return;
    }

    this.scanning = true;
    const t0 = Date.now();
    const confirmStartAt = t0;
    try {
      const prevLocked = !manual && this.wasPanelOpen ? this.lockedScan : null;

      // Hard-lock fast path: while panel is open with NO user interaction, only verify
      // the panel hasn't closed (with loose hysteresis so dark rune tooltips never drop it).
      if (prevLocked && !this.interactionDirty) {
        const probe = this.probePanelPresence(
          this.config.customRegion ? 0.06 : 0.08,
        );
        if (probe.closed) {
          this.emitClosed(false);
        }
        return;
      }

      // Interaction-triggered re-check while locked: wait for settle & tooltip clear,
      // then run a single silent OCR check without flashing the spinner.
      let preCapturedPass1: RecognizedFrame | null = null;
      let spinnerShown = false;
      if (prevLocked && this.interactionDirty) {
        const probe = this.probePanelPresence(
          this.config.customRegion ? 0.1 : 0.16,
        );
        if (probe.closed) {
          this.emitClosed(false);
          return;
        }
        if (
          probe.allBlack ||
          Date.now() - this.lastInteractionAt < INTERACTION_DEBOUNCE_MS
        ) {
          return;
        }
        if (
          probe.cropped &&
          hasDarkTooltipOcclusion(
            probe.cropped.data,
            probe.cropped.width,
            probe.cropped.height,
            prevLocked.stripLeftCropX,
            prevLocked.stripRightCropX,
            prevLocked.rowCentersCropY,
            prevLocked.rowPitchCropPx,
          )
        ) {
          return;
        }

        const check = await this.captureAndRecognizeOnce(false);
        if (!check.ok) {
          if (check.closed) {
            this.emitClosed(false);
          }
          return;
        }
        const checkSig = buildPanelSignature(check.frame.rows);
        if (
          checkSig === prevLocked.signature ||
          isMatchingLockedRows(check.frame.rows, prevLocked.rows)
        ) {
          this.interactionDirty = false;
          this.lastHash = check.frame.croppedHash;
          return;
        }
        // Rows genuinely changed (e.g. reroll / scroll) -> show spinner & confirm!
        preCapturedPass1 = check.frame;
        this.emitScanning(manual, prevLocked);
        spinnerShown = true;
      }

      // Initial auto-open / manual scan pre-gate
      let preCropHash: number | null = null;
      if (!spinnerShown) {
        const pre = this.capturePreGate(manual, t0);
        if (!pre.ok) return;
        if (
          !manual &&
          (this.lastHash === pre.croppedHash ||
            this.lastNegativeHash === pre.croppedHash)
        ) {
          return;
        }
        preCropHash = pre.croppedHash;

        // Only flash "Scanning..." upfront on explicit manual scans; on unconfirmed auto-open,
        // wait until Pass 1 OCR confirms actual panel rows so Atlas/desert screens never flash.
        if (manual) {
          this.emitScanning(true, prevLocked, pre.estRightX);
          spinnerShown = true;
        } else {
          await sleep(OPEN_SETTLE_DELAY_MS);
          if (this.shouldAbortAutoScan()) {
            return;
          }
        }
      }

      let frame1: RecognizedFrame;
      if (preCapturedPass1) {
        frame1 = preCapturedPass1;
      } else {
        const attempt1 = await this.captureAndRecognizeOnce(manual);
        if (!attempt1.ok) {
          if (attempt1.error && manual) {
            this.emitResult({
              panelOpen: false,
              manual: true,
              scanning: false,
              panelRightX: 0.35,
              headerCenterY: 0.08,
              rowPitch: 0.044,
              rows: [],
              elapsedMs: Date.now() - t0,
              error: attempt1.error,
            });
          } else if (attempt1.closed) {
            if (!manual && !this.wasPanelOpen && preCropHash !== null) {
              // Cache negative frame hash so a static non-panel screen never re-OCRs in a loop
              this.lastNegativeHash = preCropHash;
            }
            if (spinnerShown || this.wasPanelOpen || manual) {
              this.emitClosed(manual);
            }
          }
          return;
        }
        frame1 = attempt1.frame;
        this.lastNegativeHash = null;
        if (!spinnerShown) {
          this.emitScanning(false, prevLocked, frame1.panelRightX);
          spinnerShown = true;
        }
      }

      // Wait and confirm with Pass 2 (and optional Pass 3 tie-breaker) before locking
      await sleep(CONFIRM_PASS_2_DELAY_MS);
      if (!manual && this.shouldAbortAutoScan()) {
        this.emitClosed(false);
        return;
      }

      let chosen = frame1;
      const attempt2 = await this.captureAndRecognizeOnce(manual);
      if (!attempt2.ok) {
        if (attempt2.closed) {
          this.emitClosed(manual);
          return;
        }
      } else {
        const sig1 = buildPanelSignature(frame1.rows);
        const sig2 = buildPanelSignature(attempt2.frame.rows);
        if (sig1 === sig2) {
          chosen = attempt2.frame;
        } else {
          await sleep(CONFIRM_PASS_3_DELAY_MS);
          if (!manual && this.shouldAbortAutoScan()) {
            this.emitClosed(false);
            return;
          }
          const attempt3 = await this.captureAndRecognizeOnce(manual);
          if (attempt3.ok) {
            chosen = attempt3.frame;
          } else if (attempt3.closed) {
            this.emitClosed(manual);
            return;
          } else {
            chosen = attempt2.frame;
          }
        }
      }

      const finalSignature = buildPanelSignature(chosen.rows);
      this.lockedScan = {
        panelRightX: chosen.panelRightX,
        headerCenterY: chosen.headerCenterY,
        rowPitch: chosen.rowPitch,
        rows: chosen.rows,
        signature: finalSignature,
        stripLeftCropX: chosen.stripLeftCropX,
        stripRightCropX: chosen.stripRightCropX,
        stripTopCropY: chosen.stripTopCropY,
        stripBottomCropY: chosen.stripBottomCropY,
        stripHash: chosen.stripHash,
        rowCentersCropY: chosen.rowCentersCropY,
        rowPitchCropPx: chosen.rowPitchCropPx,
      };
      this.lastHash = chosen.croppedHash;
      this.wasPanelOpen = true;
      this.interactionDirty = this.lastInteractionAt > confirmStartAt;
      this.emitResult({
        panelOpen: true,
        manual,
        scanning: false,
        panelRightX: chosen.panelRightX,
        headerCenterY: chosen.headerCenterY,
        rowPitch: chosen.rowPitch,
        rows: chosen.rows,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.write(`warn [ExpeditionScanner] Scan error: ${msg}`);
      const surfaceError =
        manual ||
        (this.ocr.isPermanentlyUnavailable && !this.reportedUnavailable);
      if (surfaceError) {
        if (this.ocr.isPermanentlyUnavailable) {
          this.reportedUnavailable = true;
        }
        this.emitResult({
          panelOpen: false,
          manual: true,
          panelRightX: 0.35,
          headerCenterY: 0.08,
          rowPitch: 0.044,
          rows: [],
          elapsedMs: Date.now() - t0,
          error: msg,
        });
      }
    } finally {
      this.scanning = false;
      if (this.pendingManualScan) {
        this.pendingManualScan = false;
        void this.scanOnce(true);
      }
    }
  }

  dispose(): void {
    this.stopPolling();
    if (this.dismissCheckTimer) {
      clearTimeout(this.dismissCheckTimer);
      this.dismissCheckTimer = null;
    }
    uIOhook.off("keydown", this.onKeydown);
    uIOhook.off("mousedown", this.onMousedown);
    uIOhook.off("mouseup", this.onMouseup);
    uIOhook.off("wheel", this.onWheel);
    this.ocr.stop();
  }

  private markInteraction(): void {
    this.interactionDirty = true;
    this.lastInteractionAt = Date.now();
  }

  private shouldAbortAutoScan(): boolean {
    return (
      !this.config.enabled ||
      !this.poeWindow.isActive ||
      this.overlay.isInteractable
    );
  }

  private emitScanning(
    manual: boolean,
    prevLocked: LockedScanState | null,
    estRightX?: number,
  ): void {
    this.emitResult({
      panelOpen: true,
      manual,
      scanning: true,
      panelRightX: prevLocked?.panelRightX ?? estRightX ?? 0.35,
      headerCenterY: prevLocked?.headerCenterY ?? 0.08,
      rowPitch: prevLocked?.rowPitch ?? 0.044,
      rows: [],
      elapsedMs: 0,
    });
  }

  private probePanelPresence(minWarm: number): {
    closed: boolean;
    allBlack?: boolean;
    cropped?: { data: Buffer; width: number; height: number; hash: number };
  } {
    const bounds = this.poeWindow.bounds;
    if (!bounds || bounds.width < 100 || bounds.height < 100) {
      return { closed: true };
    }
    const fullBgra = this.poeWindow.screenshot();
    const expectedBytes = bounds.width * bounds.height * 4;
    if (!fullBgra || fullBgra.length < expectedBytes) {
      return { closed: false };
    }
    const pillarLeftX = this.config.customRegion
      ? 0
      : detectLeftPillarboxOffset(fullBgra, bounds.width, bounds.height);
    const rect = computeCaptureRect(
      bounds.width,
      bounds.height,
      this.config.customRegion,
      pillarLeftX,
    );
    const cropped = cropBgraWithHash(
      fullBgra,
      bounds.width,
      bounds.height,
      rect,
    );
    const analysis = analyzeParchmentCrop(
      cropped.data,
      cropped.width,
      cropped.height,
    );
    if (analysis.allBlack) {
      return { closed: false, allBlack: true, cropped };
    }
    if (
      !hasParchmentPanel(cropped.data, cropped.width, cropped.height, minWarm)
    ) {
      return { closed: true };
    }
    return { closed: false, cropped };
  }

  private capturePreGate(
    manual: boolean,
    t0: number,
  ): { ok: true; croppedHash: number; estRightX: number } | { ok: false } {
    const bounds = this.poeWindow.bounds;
    if (!bounds || bounds.width < 100 || bounds.height < 100) {
      return { ok: false };
    }
    const fullBgra = this.poeWindow.screenshot();
    const expectedBytes = bounds.width * bounds.height * 4;
    if (!fullBgra || fullBgra.length < expectedBytes) {
      const msg = `Screenshot capture failed (${fullBgra?.length ?? 0}/${expectedBytes} bytes, bounds=${bounds.width}x${bounds.height}).`;
      if (manual) {
        this.logger.write(`warn [Expedition] ${msg}`);
        this.emitResult({
          panelOpen: false,
          manual: true,
          scanning: false,
          panelRightX: 0.35,
          headerCenterY: 0.08,
          rowPitch: 0.044,
          rows: [],
          elapsedMs: Date.now() - t0,
          error: msg,
        });
      } else {
        this.logPreGateThrottled(
          `warn [Expedition] Auto pre-gate skipped: ${msg}`,
        );
      }
      return { ok: false };
    }

    const pillarLeftX = this.config.customRegion
      ? 0
      : detectLeftPillarboxOffset(fullBgra, bounds.width, bounds.height);
    const rect = computeCaptureRect(
      bounds.width,
      bounds.height,
      this.config.customRegion,
      pillarLeftX,
    );
    const cropped = cropBgraWithHash(
      fullBgra,
      bounds.width,
      bounds.height,
      rect,
    );
    const analysis = analyzeParchmentCrop(
      cropped.data,
      cropped.width,
      cropped.height,
    );
    if (analysis.allBlack) {
      const detail = `bounds=${bounds.width}x${bounds.height} pillarLeftX=${pillarLeftX} crop=${rect.x},${rect.y} ${rect.width}x${rect.height} allBlack=true meanRGB=(${analysis.meanR},${analysis.meanG},${analysis.meanB})`;
      if (manual) {
        this.logger.write(
          `warn [Expedition] All-black capture on manual scan: ${detail}`,
        );
        this.emitResult({
          panelOpen: false,
          manual: true,
          scanning: false,
          panelRightX: 0.35,
          headerCenterY: 0.08,
          rowPitch: 0.044,
          rows: [],
          elapsedMs: Date.now() - t0,
          error:
            "Could not read the screen (Windows returned an all-black frame). Check borderless/windowed mode, HDR, or run as administrator.",
        });
      } else {
        this.logPreGateThrottled(
          `warn [Expedition] Auto pre-gate skipped: ${detail}`,
        );
      }
      return { ok: false };
    }

    if (!manual) {
      const isCustom = Boolean(this.config.customRegion);
      if (!hasRuneshapeBookStructure(analysis, isCustom)) {
        this.logPreGateThrottled(
          `info [Expedition] Auto pre-gate: bounds=${bounds.width}x${bounds.height} pillarLeftX=${pillarLeftX} crop=${rect.x},${rect.y} ${rect.width}x${rect.height} warm=${(analysis.warmRatio * 100).toFixed(1)}% hdrIvory=${(analysis.hdrIvoryRatio * 100).toFixed(1)}% minQuad=${(analysis.minQuadRatio * 100).toFixed(1)}% solidRow=${(analysis.solidRowRatio * 100).toFixed(1)}% dividers=${analysis.horizontalDividers}`,
        );
        this.lastHash = null;
        this.lastNegativeHash = null;
        this.lockedScan = null;
        if (this.wasPanelOpen) {
          this.emitClosed(false);
        }
        return { ok: false };
      }
    }

    return {
      ok: true,
      croppedHash: cropped.hash,
      estRightX: (rect.x + Math.round(cropped.width * 0.85)) / bounds.width,
    };
  }

  private async captureAndRecognizeOnce(
    manual: boolean,
  ): Promise<RecognitionAttempt> {
    const t0 = Date.now();
    const bounds = this.poeWindow.bounds;
    if (!bounds || bounds.width < 100 || bounds.height < 100) {
      return { ok: false, closed: true };
    }
    const fullBgra = this.poeWindow.screenshot();
    const expectedBytes = bounds.width * bounds.height * 4;
    if (!fullBgra || fullBgra.length < expectedBytes) {
      return {
        ok: false,
        error: `Screenshot capture failed (${fullBgra?.length ?? 0}/${expectedBytes} bytes, bounds=${bounds.width}x${bounds.height}).`,
      };
    }

    const pillarLeftX = this.config.customRegion
      ? 0
      : detectLeftPillarboxOffset(fullBgra, bounds.width, bounds.height);
    const rect = computeCaptureRect(
      bounds.width,
      bounds.height,
      this.config.customRegion,
      pillarLeftX,
    );
    const cropped = cropBgraWithHash(
      fullBgra,
      bounds.width,
      bounds.height,
      rect,
    );
    const analysis = analyzeParchmentCrop(
      cropped.data,
      cropped.width,
      cropped.height,
    );
    if (analysis.allBlack) {
      return {
        ok: false,
        allBlack: true,
        error:
          "Could not read the screen (Windows returned an all-black frame). Check borderless/windowed mode, HDR, or run as administrator.",
      };
    }
    if (!manual) {
      const isCustom = Boolean(this.config.customRegion);
      if (this.wasPanelOpen) {
        const minWarm = isCustom ? 0.1 : 0.16;
        if (
          !hasParchmentPanel(
            cropped.data,
            cropped.width,
            cropped.height,
            minWarm,
          )
        ) {
          return { ok: false, closed: true };
        }
      } else if (!hasRuneshapeBookStructure(analysis, isCustom)) {
        return { ok: false, closed: true };
      }
    }

    const scaled = downscaleBgraIfNeeded(
      cropped.data,
      cropped.width,
      cropped.height,
    );
    const bmp = encodeTopDownBgraBmp(scaled.data, scaled.width, scaled.height);
    const scaledLines = await this.ocr.recognize(bmp);
    const rawLines: OcrLineBox[] =
      scaled.scale === 1
        ? scaledLines
        : scaledLines.map((l) => ({
            text: l.text,
            x: Math.round(l.x / scaled.scale),
            y: Math.round(l.y / scaled.scale),
            width: Math.round(l.width / scaled.scale),
            height: Math.round(l.height / scaled.scale),
          }));

    const candidateLines = filterPanelLines(rawLines, cropped.width).filter(
      (line) =>
        isLineOnParchment(cropped.data, cropped.width, cropped.height, line),
    );
    this.logger.write(
      `info [Expedition] Scan (${manual ? "manual" : "auto"}): rawLines=${rawLines.length} panelLines=${candidateLines.length} crop=${rect.x},${rect.y} ${rect.width}x${rect.height} pillarLeftX=${pillarLeftX} warm=${(analysis.warmRatio * 100).toFixed(1)}% hdrIvory=${(analysis.hdrIvoryRatio * 100).toFixed(1)}% elapsed=${Date.now() - t0}ms`,
    );
    if (candidateLines.length === 0) {
      if (rawLines.length > 0) {
        this.logger.write(
          `info [Expedition] Raw OCR texts (0 passed parchment filter): ${rawLines
            .slice(0, 8)
            .map((l) => JSON.stringify(l.text))
            .join(", ")}`,
        );
      }
      return { ok: false, closed: true };
    }

    const layout = estimatePanelLayout(
      cropped.data,
      cropped.width,
      cropped.height,
      candidateLines,
    );
    const panelRightCropX = findParchmentRightEdge(
      cropped.data,
      cropped.width,
      cropped.height,
      candidateLines,
      layout.rowPitch,
    );

    let prevLineBottomY: number | undefined;
    let firstRowTopCropY: number | undefined;
    const rows: ExpeditionOcrRow[] = candidateLines.map((line, i) => {
      const gilded = detectRowGildedTiles(
        cropped.data,
        cropped.width,
        cropped.height,
        line,
        panelRightCropX,
        layout,
        prevLineBottomY,
      );
      if (i === 0) {
        firstRowTopCropY = gilded.rowTop;
      }
      prevLineBottomY = line.y + line.height;
      return {
        text: line.text,
        y: (rect.y + line.y) / bounds.height,
        height: line.height / bounds.height,
        centerY: (rect.y + gilded.centerY) / bounds.height,
        rowTop: (rect.y + gilded.rowTop) / bounds.height,
        rowHeight:
          Math.max(1, gilded.rowBottom - gilded.rowTop + 1) / bounds.height,
        textXLeft: (rect.x + line.x) / bounds.width,
        xRight: (rect.x + line.x + line.width) / bounds.width,
        gildedIndices: gilded.gildedIndices,
        detectedTileCount: gilded.detectedTileCount,
      };
    });

    const headerTitleLine = findHeaderTitleLine(
      rawLines,
      candidateLines[0].y,
      layout.rowPitch,
      cropped.data,
      cropped.width,
      cropped.height,
    );
    const fallbackFirstRowTopCropY =
      firstRowTopCropY ??
      Math.max(
        0,
        Math.round(
          candidateLines[0].y +
            candidateLines[0].height * 0.45 -
            layout.rowPitch * 0.48,
        ),
      );
    const headerCropY = headerTitleLine
      ? Math.max(10, headerTitleLine.y + headerTitleLine.height * 0.5)
      : Math.max(10, fallbackFirstRowTopCropY - layout.rowPitch * 0.48);
    const stripLeftCropX = layout.stripLeft;
    const stripRightCropX = Math.max(
      layout.stripLeft + 1,
      Math.round(panelRightCropX - layout.rowPitch * 1.03),
    );
    const stripTopCropY = Math.max(
      0,
      Math.round(candidateLines[0].y - layout.rowPitch * 0.35),
    );
    const lastLine = candidateLines[candidateLines.length - 1];
    const stripBottomCropY = Math.min(
      cropped.height - 1,
      Math.round(lastLine.y + lastLine.height + layout.rowPitch * 0.35),
    );
    const stripHash = computeInteriorStripHash(
      cropped.data,
      cropped.width,
      cropped.height,
      stripLeftCropX,
      stripTopCropY,
      stripRightCropX,
      stripBottomCropY,
    );

    return {
      ok: true,
      frame: {
        boundsWidth: bounds.width,
        boundsHeight: bounds.height,
        croppedHash: cropped.hash,
        panelRightX: (rect.x + panelRightCropX) / bounds.width,
        headerCenterY: (rect.y + headerCropY) / bounds.height,
        rowPitch: layout.rowPitch / bounds.height,
        rows,
        stripLeftCropX,
        stripRightCropX,
        stripTopCropY,
        stripBottomCropY,
        stripHash,
        rowCentersCropY: candidateLines.map((l) => l.y + l.height * 0.45),
        rowPitchCropPx: layout.rowPitch,
      },
    };
  }

  /**
   * In hotkey-only mode (zero background polling), if cards are currently shown and the player
   * presses Esc or clicks in-game (e.g. picking a reward), run a single sub-ms parchment check
   * shortly after so cards auto-clear once the remnant panel closes.
   */
  private scheduleHotkeyDismissCheck(): void {
    if (
      !this.config.enabled ||
      this.config.mode !== "hotkey" ||
      !this.wasPanelOpen ||
      !this.poeWindow.isActive ||
      this.overlay.isInteractable
    ) {
      return;
    }
    if (this.dismissCheckTimer) clearTimeout(this.dismissCheckTimer);
    this.dismissCheckTimer = setTimeout(() => {
      this.dismissCheckTimer = null;
      if (
        !this.wasPanelOpen ||
        this.config.mode !== "hotkey" ||
        !this.poeWindow.isActive ||
        this.scanning
      ) {
        return;
      }
      const bounds = this.poeWindow.bounds;
      if (!bounds || bounds.width < 100 || bounds.height < 100) return;
      try {
        const fullBgra = this.poeWindow.screenshot();
        if (!fullBgra || fullBgra.length < bounds.width * bounds.height * 4) {
          return;
        }
        const pillarLeftX = this.config.customRegion
          ? 0
          : detectLeftPillarboxOffset(fullBgra, bounds.width, bounds.height);
        const rect = computeCaptureRect(
          bounds.width,
          bounds.height,
          this.config.customRegion,
          pillarLeftX,
        );
        const cropped = cropBgraWithHash(
          fullBgra,
          bounds.width,
          bounds.height,
          rect,
        );
        const minWarm = this.config.customRegion ? 0.1 : 0.16;
        if (
          !hasParchmentPanel(
            cropped.data,
            cropped.width,
            cropped.height,
            minWarm,
          )
        ) {
          this.lastHash = null;
          this.lockedScan = null;
          this.emitClosed(false);
        }
      } catch {
        // ignore transient capture error
      }
    }, 320);
  }

  private syncPolling(): void {
    if (
      !this.config.enabled ||
      this.config.mode !== "auto" ||
      !this.poeWindow.isActive
    ) {
      this.stopPolling();
      return;
    }
    if (this.pollTimer) return;

    const bounds = this.poeWindow.bounds;
    this.logger.write(
      `info [Expedition] Auto-polling started (bounds=${bounds?.width ?? 0}x${bounds?.height ?? 0}, poll=${this.config.pollIntervalMs}ms, customRegion=${Boolean(this.config.customRegion)})`,
    );

    // Immediate first probe when entering PoE2 with auto mode armed
    void this.scanOnce(false);
    this.pollTimer = setInterval(() => {
      if (!this.overlay.isInteractable && this.poeWindow.isActive) {
        void this.scanOnce(false);
      }
    }, this.config.pollIntervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private emitClosed(manual: boolean): void {
    this.wasPanelOpen = false;
    this.lastHash = null;
    this.lockedScan = null;
    this.interactionDirty = false;
    this.emitResult({
      panelOpen: false,
      manual,
      scanning: false,
      panelRightX: 0.35,
      headerCenterY: 0.08,
      rowPitch: 0.044,
      rows: [],
      elapsedMs: 0,
    });
  }

  private logPreGateThrottled(line: string): void {
    const now = Date.now();
    if (now - this.lastPreGateLogAt >= PRE_GATE_LOG_INTERVAL_MS) {
      this.lastPreGateLogAt = now;
      this.logger.write(line);
    }
  }

  private emitResult(result: ExpeditionScanResult): void {
    this.server.sendEventTo("broadcast", {
      name: "MAIN->OVERLAY::expedition-result",
      payload: result,
    });
  }
}

/**
 * Finds the panel header OCR line ("Runeshape Combinations") sitting on parchment
 * strictly above the first reward row within `rowPitch * 3.5`.
 */
export function findHeaderTitleLine(
  rawLines: readonly OcrLineBox[],
  firstRewardY: number,
  rowPitch: number,
  cropBgra: Buffer,
  cropWidth: number,
  cropHeight: number,
): OcrLineBox | null {
  const maxDistance = rowPitch * 3.5;
  let best: OcrLineBox | null = null;
  for (const line of rawLines) {
    const trimmed = line.text.trim();
    if (!/runeshape|combination/i.test(trimmed)) continue;
    const bottomY = line.y + line.height;
    if (bottomY > firstRewardY) continue;
    if (firstRewardY - bottomY > maxDistance) continue;
    if (!isLineOnParchment(cropBgra, cropWidth, cropHeight, line)) continue;
    if (!best || bottomY > best.y + best.height) {
      best = { ...line, text: trimmed };
    }
  }
  return best;
}

/**
 * Filters OCR lines down to plausible reward rows inside the parchment panel,
 * discarding the panel title ("Runeshape Combinations") and tiny 1-2 char UI noise.
 */
function filterPanelLines(lines: OcrLineBox[], cropWidth: number): OcrLineBox[] {
  const out: OcrLineBox[] = [];
  for (const line of lines) {
    const trimmed = line.text.trim();
    if (trimmed.length < 4) continue;
    // Ignore panel header
    if (/runeshape|combination/i.test(trimmed)) continue;
    // Reward text in PoE 2 sits right-aligned or below icons inside the parchment panel
    // (skip extreme far-left glyph misreads that have very tiny width).
    if (line.width < Math.max(24, cropWidth * 0.08)) continue;
    if (line.height < 6) continue;
    out.push({ ...line, text: trimmed });
  }
  out.sort((a, b) => a.y - b.y);
  return out;
}

function normalizeRowText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isMatchingLockedRows(
  nextRows: readonly ExpeditionOcrRow[],
  lockedRows: readonly ExpeditionOcrRow[],
): boolean {
  if (nextRows.length === 0 || nextRows.length > lockedRows.length) return false;
  return nextRows.every((nr) =>
    lockedRows.some(
      (lr) =>
        Math.abs(nr.centerY - lr.centerY) < 0.015 &&
        normalizeRowText(nr.text) === normalizeRowText(lr.text),
    ),
  );
}

function normalizeSignatureText(s: string): string {
  const trimmed = s.trim();
  const leadMatch = trimmed.match(/^([0-9Il|!OZzSs]{1,3})\s*[xX×]\s+(.+)$/);
  const body = leadMatch
    ? `${leadMatch[1]
        .replace(/[Il|!]/g, "1")
        .replace(/O/g, "0")
        .replace(/[Zz]/g, "2")
        .replace(/[Ss]/g, "5")}x ${leadMatch[2]}`
    : trimmed;
  return normalizeRowText(body);
}

function buildPanelSignature(rows: readonly ExpeditionOcrRow[]): string {
  return rows
    .map(
      (r) =>
        `${normalizeSignatureText(r.text)}[${r.gildedIndices.join(",")}]`,
    )
    .join("|");
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
