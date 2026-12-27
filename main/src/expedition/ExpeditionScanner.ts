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
  isLineOnParchment,
  type OcrLineBox,
} from "./pixel-analysis";
import { WinOcrWorker } from "./WinOcrWorker";

const DEFAULT_POLL_MS = 350;
const MIN_POLL_MS = 200;
const MAX_POLL_MS = 2000;
const PRE_GATE_LOG_INTERVAL_MS = 10_000;

interface LockedScanState {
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
  private lastPreGateLogAt = 0;
  private hasLoggedConfig = false;
  private lockedScan: LockedScanState | null = null;
  private wasPanelOpen = false;
  private reportedUnavailable = false;

  private readonly onKeydown = (e: { keycode: number }) => {
    if (e.keycode === UiohookKey.Escape) {
      this.scheduleHotkeyDismissCheck();
    }
  };

  private readonly onMousedown = () => {
    this.scheduleHotkeyDismissCheck();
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

    this.poeWindow.on("active-change", (isActive) => {
      if (!isActive) {
        this.stopPolling();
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
      this.lockedScan = null;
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
      this.lockedScan = null;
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
    try {
      const fullBgra = this.poeWindow.screenshot();
      const expectedBytes = bounds.width * bounds.height * 4;
      if (!fullBgra || fullBgra.length < expectedBytes) {
        const msg = `Screenshot capture failed (${fullBgra?.length ?? 0}/${expectedBytes} bytes, bounds=${bounds.width}x${bounds.height}).`;
        if (manual) {
          this.logger.write(`warn [Expedition] ${msg}`);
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
        } else {
          this.logPreGateThrottled(`warn [Expedition] Auto pre-gate skipped: ${msg}`);
        }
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
      const analysis = analyzeParchmentCrop(
        cropped.data,
        cropped.width,
        cropped.height,
      );

      if (analysis.allBlack) {
        const detail = `bounds=${bounds.width}x${bounds.height} pillarLeftX=${pillarLeftX} crop=${rect.x},${rect.y} ${rect.width}x${rect.height} allBlack=true meanRGB=(${analysis.meanR},${analysis.meanG},${analysis.meanB})`;
        if (manual) {
          this.logger.write(`warn [Expedition] All-black capture on manual scan: ${detail}`);
          this.emitResult({
            panelOpen: false,
            manual: true,
            panelRightX: 0.35,
            headerCenterY: 0.08,
            rowPitch: 0.044,
            rows: [],
            elapsedMs: Date.now() - t0,
            error:
              "Could not read the screen (Windows returned an all-black frame). Check borderless/windowed mode, HDR, or run as administrator.",
          });
        } else {
          this.logPreGateThrottled(`warn [Expedition] Auto pre-gate skipped: ${detail}`);
        }
        return;
      }

      // Sub-millisecond pre-gate in auto mode (including custom regions, with a looser
      // warm-pixel threshold): ensures OCR never runs during combat/mapping.
      if (!manual) {
        const minWarm = this.config.customRegion ? 0.1 : 0.16;
        if (
          !hasParchmentPanel(
            cropped.data,
            cropped.width,
            cropped.height,
            minWarm,
          )
        ) {
          this.logPreGateThrottled(
            `info [Expedition] Auto pre-gate: bounds=${bounds.width}x${bounds.height} pillarLeftX=${pillarLeftX} crop=${rect.x},${rect.y} ${rect.width}x${rect.height} warm=${(analysis.warmRatio * 100).toFixed(1)}% upperWarm=${(analysis.upperWarmRatio * 100).toFixed(1)}% hdrIvory=${(analysis.hdrIvoryRatio * 100).toFixed(1)}% allBlack=${analysis.allBlack} meanRGB=(${analysis.meanR},${analysis.meanG},${analysis.meanB}) minWarm=${(minWarm * 100).toFixed(0)}%`,
          );
          this.lastHash = null;
          this.lockedScan = null;
          if (this.wasPanelOpen) {
            this.emitClosed(false);
          }
          return;
        }
      }

      // While a panel is already locked open, ignore outside shimmer and dark hover tooltips
      const prevLocked = this.wasPanelOpen ? this.lockedScan : null;
      if (!manual && prevLocked) {
        const interiorHash = computeInteriorStripHash(
          cropped.data,
          cropped.width,
          cropped.height,
          prevLocked.stripLeftCropX,
          prevLocked.stripTopCropY,
          prevLocked.stripRightCropX,
          prevLocked.stripBottomCropY,
        );
        if (interiorHash === prevLocked.stripHash) {
          this.lastHash = cropped.hash;
          return;
        }
        if (
          hasDarkTooltipOcclusion(
            cropped.data,
            cropped.width,
            cropped.height,
            prevLocked.stripLeftCropX,
            prevLocked.stripRightCropX,
            prevLocked.rowCentersCropY,
            prevLocked.rowPitchCropPx,
          )
        ) {
          return;
        }
      }

      // Skip OCR when nothing changed in the cropped region
      if (!manual && this.lastHash === cropped.hash) {
        return;
      }

      // Notify UI immediately to hide stale cards and display a clean loading spinner
      this.emitResult({
        panelOpen: true,
        manual,
        scanning: true,
        panelRightX:
          prevLocked?.panelRightX ??
          (rect.x + Math.round(cropped.width * 0.85)) / bounds.width,
        headerCenterY: prevLocked?.headerCenterY ?? 0.08,
        rowPitch: prevLocked?.rowPitch ?? 0.044,
        rows: [],
        elapsedMs: 0,
      });

      // Enforce WinRT OcrEngine MaxImageDimension on very large 4K/custom regions
      const scaled = downscaleBgraIfNeeded(
        cropped.data,
        cropped.width,
        cropped.height,
      );
      const bmp = encodeTopDownBgraBmp(
        scaled.data,
        scaled.width,
        scaled.height,
      );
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
      this.lastHash = cropped.hash;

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
        if (this.wasPanelOpen || manual) {
          this.emitClosed(manual);
        }
        return;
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
      const rows: ExpeditionOcrRow[] = candidateLines.map((line) => {
        const gilded = detectRowGildedTiles(
          cropped.data,
          cropped.width,
          cropped.height,
          line,
          panelRightCropX,
          layout,
          prevLineBottomY,
        );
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

      const firstCenterCropY =
        candidateLines[0].y + candidateLines[0].height * 0.45;
      const headerCropY = Math.max(
        10,
        firstCenterCropY - layout.rowPitch * 0.98,
      );

      const keepLockedRows =
        !manual &&
        prevLocked !== null &&
        isMatchingLockedRows(rows, prevLocked.rows);
      const finalRows = keepLockedRows ? prevLocked.rows : rows;
      const finalPanelRightX = prevLocked
        ? prevLocked.panelRightX
        : (rect.x + panelRightCropX) / bounds.width;
      const finalHeaderCenterY = keepLockedRows
        ? prevLocked.headerCenterY
        : (rect.y + headerCropY) / bounds.height;
      const finalRowPitch = keepLockedRows
        ? prevLocked.rowPitch
        : layout.rowPitch / bounds.height;

      const stripLeftCropX = keepLockedRows
        ? prevLocked.stripLeftCropX
        : layout.stripLeft;
      const stripRightCropX = keepLockedRows
        ? prevLocked.stripRightCropX
        : Math.max(
            layout.stripLeft + 1,
            Math.round(panelRightCropX - layout.rowPitch * 1.03),
          );
      const stripTopCropY = keepLockedRows
        ? prevLocked.stripTopCropY
        : Math.max(0, Math.round(candidateLines[0].y - layout.rowPitch * 0.35));
      const lastLine = candidateLines[candidateLines.length - 1];
      const stripBottomCropY = keepLockedRows
        ? prevLocked.stripBottomCropY
        : Math.min(
            cropped.height - 1,
            Math.round(lastLine.y + lastLine.height + layout.rowPitch * 0.35),
          );
      const newStripHash = computeInteriorStripHash(
        cropped.data,
        cropped.width,
        cropped.height,
        stripLeftCropX,
        stripTopCropY,
        stripRightCropX,
        stripBottomCropY,
      );

      this.lockedScan = {
        panelRightX: finalPanelRightX,
        headerCenterY: finalHeaderCenterY,
        rowPitch: finalRowPitch,
        rows: finalRows,
        stripLeftCropX,
        stripRightCropX,
        stripTopCropY,
        stripBottomCropY,
        stripHash: newStripHash,
        rowCentersCropY: keepLockedRows
          ? prevLocked.rowCentersCropY
          : candidateLines.map((l) => l.y + l.height * 0.45),
        rowPitchCropPx: keepLockedRows
          ? prevLocked.rowPitchCropPx
          : layout.rowPitch,
      };

      this.wasPanelOpen = true;
      this.emitResult({
        panelOpen: true,
        manual,
        scanning: false,
        panelRightX: finalPanelRightX,
        headerCenterY: finalHeaderCenterY,
        rowPitch: finalRowPitch,
        rows: finalRows,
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
    this.ocr.stop();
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
