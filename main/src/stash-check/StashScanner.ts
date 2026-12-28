import { clipboard } from "electron";
import { uIOhook, UiohookKey } from "uiohook-napi";
import type {
  StashCheckHostConfig,
  StashSnapshotItem,
  StashSnapshotProgress,
  StashSnapshotResult,
} from "../../../ipc/types";
import type { Logger } from "../RemoteLogger";
import type { ServerEvents } from "../server";
import type { GameWindow } from "../windowing/GameWindow";
import type { OverlayWindow } from "../windowing/OverlayWindow";
import {
  autoAlignStashGridRect,
  detectOccupiedCells,
  detectStashGridSize,
  hasHoverTooltip,
  rectToNormalizedRegion,
} from "./stash-grid-detector";
import {
  ITEM_PREFIXES,
  loadItemFootprintIndex,
  scanOccupiedStashCells,
  type ItemFootprintIndex,
  type ProbeCellOutcome,
} from "./stash-item-footprint";
import { WinCursorWorker, type CursorPoint } from "./WinCursorWorker";

const DEFAULT_HOVER_DELAY_MS = 45;
const MIN_HOVER_DELAY_MS = 18;
const MAX_HOVER_DELAY_MS = 200;
const TOOLTIP_RETRY_DELAY_MS = 30;
const BASELINE_SETTLE_MS = 55;
const MAX_CONSECUTIVE_EMPTY_COPIES = 2;
const CLIPBOARD_POLL_MS = 16;
const CLIPBOARD_POLL_LIMIT_MS = 120;
const MOUSE_YANK_THRESHOLD_PX = 90;

export class StashScanner {
  private readonly cursor: WinCursorWorker;
  private config: StashCheckHostConfig = {
    gridMode: "auto",
    hoverDelayMs: DEFAULT_HOVER_DELAY_MS,
    customRegion: null,
  };
  private language = "en";
  private footprintIndex: ItemFootprintIndex | null = null;
  private scanning = false;
  private cancelRequested = false;

  constructor(
    private readonly logger: Logger,
    private readonly server: ServerEvents,
    private readonly poeWindow: GameWindow,
    private readonly overlay: OverlayWindow,
  ) {
    this.cursor = new WinCursorWorker(logger);

    this.server.onEventAnyClient("CLIENT->MAIN::stash-snapshot", (e) => {
      if (e.action === "cancel") {
        this.cancelRequested = true;
      } else if (e.action === "snapshot") {
        void this.runSnapshot();
      }
    });
  }

  updateConfig(cfg: StashCheckHostConfig | undefined, language?: string): void {
    const rawDelay = cfg?.hoverDelayMs;
    const safeDelay =
      typeof rawDelay === "number" && Number.isFinite(rawDelay)
        ? Math.min(MAX_HOVER_DELAY_MS, Math.max(MIN_HOVER_DELAY_MS, Math.round(rawDelay)))
        : DEFAULT_HOVER_DELAY_MS;

    const safeRegion =
      cfg?.customRegion &&
      Number.isFinite(cfg.customRegion.x) &&
      Number.isFinite(cfg.customRegion.y) &&
      Number.isFinite(cfg.customRegion.width) &&
      Number.isFinite(cfg.customRegion.height) &&
      cfg.customRegion.width > 0.05 &&
      cfg.customRegion.height > 0.05
        ? {
            x: Math.min(1, Math.max(0, cfg.customRegion.x)),
            y: Math.min(1, Math.max(0, cfg.customRegion.y)),
            width: Math.min(1, Math.max(0.05, cfg.customRegion.width)),
            height: Math.min(1, Math.max(0.05, cfg.customRegion.height)),
          }
        : null;

    this.config = {
      gridMode:
        cfg?.gridMode === "12" || cfg?.gridMode === "24" ? cfg.gridMode : "auto",
      hoverDelayMs: safeDelay,
      customRegion: safeRegion,
    };

    const nextLang = language?.trim() || "en";
    if (nextLang !== this.language || !this.footprintIndex) {
      this.language = nextLang;
      this.footprintIndex = loadItemFootprintIndex(this.language);
    }
  }

  dispose(): void {
    this.cancelRequested = true;
    this.cursor.stop();
  }

  private async runSnapshot(): Promise<void> {
    if (this.scanning) return;
    if (process.platform !== "win32") {
      this.emitResult({
        cancelled: true,
        gridSize: 12,
        region: { x: 0.016, y: 0.132, width: 0.33, height: 0.585 },
        items: [],
        elapsedMs: 0,
        error: "Stash tab snapshot is supported on Windows only.",
      });
      return;
    }

    this.scanning = true;
    this.cancelRequested = false;
    const t0 = Date.now();
    let savedCursor: CursorPoint | null = null;
    let savedClipboard = "";
    let hasSavedClipboard = false;
    let gridSize: 12 | 24 = 12;
    let normalizedRegion = { x: 0.016, y: 0.132, width: 0.33, height: 0.585 };
    const items: StashSnapshotItem[] = [];
    let cancelReason: string | undefined;

    const onKeydown = (e: { keycode: number }) => {
      if (e.keycode === UiohookKey.Escape) {
        this.cancelRequested = true;
        cancelReason = "Snapshot cancelled";
      }
    };
    const onActiveChange = (isActive: boolean) => {
      if (!isActive) {
        this.cancelRequested = true;
        cancelReason = "Snapshot cancelled: game lost focus";
      }
    };

    try {
      this.overlay.assertGameActive();
      await sleep(100);

      if (!this.poeWindow.isActive) {
        this.emitResult({
          cancelled: true,
          gridSize: 12,
          region: normalizedRegion,
          items: [],
          elapsedMs: Date.now() - t0,
          error: "Path of Exile 2 is not active.",
        });
        return;
      }

      const bounds = this.poeWindow.bounds;
      if (!bounds || bounds.width < 200 || bounds.height < 200) {
        this.emitResult({
          cancelled: true,
          gridSize: 12,
          region: normalizedRegion,
          items: [],
          elapsedMs: Date.now() - t0,
          error: "Could not read game window bounds.",
        });
        return;
      }

      // Save cursor & move to neutral left margin so any pre-existing tooltip closes before baseline capture
      savedCursor = await this.cursor.getPos();
      savedClipboard = clipboard.readText();
      hasSavedClipboard = true;

      uIOhook.on("keydown", onKeydown);
      this.poeWindow.on("active-change", onActiveChange);

      const neutralX = bounds.x + 6;
      const neutralY = bounds.y + Math.round(bounds.height * 0.5);
      await this.cursor.setPos(neutralX, neutralY);
      await sleep(BASELINE_SETTLE_MS);

      if (this.cancelRequested || !this.poeWindow.isActive) {
        this.emitResult({
          cancelled: true,
          gridSize: 12,
          region: normalizedRegion,
          items: [],
          elapsedMs: Date.now() - t0,
          error: cancelReason ?? "Snapshot cancelled",
        });
        return;
      }

      const baselineBgra = this.poeWindow.screenshot();
      if (!baselineBgra || baselineBgra.length < bounds.width * bounds.height * 4) {
        this.emitResult({
          cancelled: true,
          gridSize: 12,
          region: normalizedRegion,
          items: [],
          elapsedMs: Date.now() - t0,
          error: "Could not capture game window screenshot.",
        });
        return;
      }

      const rect = autoAlignStashGridRect(
        baselineBgra,
        bounds.width,
        bounds.height,
        this.config.customRegion,
      );
      normalizedRegion = rectToNormalizedRegion(
        rect,
        bounds.width,
        bounds.height,
      );
      gridSize = detectStashGridSize(
        baselineBgra,
        bounds.width,
        bounds.height,
        rect,
        this.config.gridMode,
      );
      const occupied = detectOccupiedCells(
        baselineBgra,
        bounds.width,
        bounds.height,
        rect,
        gridSize,
      );

      this.emitProgress({
        phase: "detecting",
        scanned: 0,
        total: occupied.length,
        found: 0,
      });

      if (occupied.length === 0) {
        this.emitResult({
          cancelled: false,
          gridSize,
          region: normalizedRegion,
          items: [],
          elapsedMs: Date.now() - t0,
        });
        return;
      }

      const cellW = rect.width / gridSize;
      const cellH = rect.height / gridSize;
      let lastExpectedCursor: CursorPoint | null = { x: neutralX, y: neutralY };

      const probeCell = async (
        col: number,
        row: number,
      ): Promise<ProbeCellOutcome> => {
        if (this.cancelRequested || !this.poeWindow.isActive) {
          this.cancelRequested = true;
          cancelReason ??= "Snapshot cancelled";
          return { status: "cancelled" };
        }

        if (lastExpectedCursor) {
          const cur = await this.cursor.getPos();
          const dist = Math.hypot(
            cur.x - lastExpectedCursor.x,
            cur.y - lastExpectedCursor.y,
          );
          if (dist > MOUSE_YANK_THRESHOLD_PX) {
            this.cancelRequested = true;
            cancelReason = "Snapshot cancelled: mouse moved";
            return { status: "cancelled" };
          }
        }

        const relX = Math.round(rect.x + (col + 0.5) * cellW);
        const relY = Math.round(rect.y + (row + 0.5) * cellH);
        const targetX = bounds.x + relX;
        const targetY = bounds.y + relY;
        const cellRect = {
          x: Math.floor(rect.x + col * cellW),
          y: Math.floor(rect.y + row * cellH),
          width: Math.ceil(cellW),
          height: Math.ceil(cellH),
        };

        await this.cursor.setPos(targetX, targetY);
        lastExpectedCursor = { x: targetX, y: targetY };
        await sleep(this.config.hoverDelayMs);

        if (this.cancelRequested || !this.poeWindow.isActive) {
          this.cancelRequested = true;
          cancelReason ??= "Snapshot cancelled";
          return { status: "cancelled" };
        }

        let hoverFrame = this.poeWindow.screenshot();
        let tooltipVisible =
          hoverFrame != null &&
          hasHoverTooltip(
            baselineBgra,
            hoverFrame,
            bounds.width,
            bounds.height,
            cellRect,
            { x: relX, y: relY },
          );

        if (!tooltipVisible) {
          await sleep(TOOLTIP_RETRY_DELAY_MS);
          if (this.cancelRequested || !this.poeWindow.isActive) {
            this.cancelRequested = true;
            cancelReason ??= "Snapshot cancelled";
            return { status: "cancelled" };
          }
          hoverFrame = this.poeWindow.screenshot();
          tooltipVisible =
            hoverFrame != null &&
            hasHoverTooltip(
              baselineBgra,
              hoverFrame,
              bounds.width,
              bounds.height,
              cellRect,
              { x: relX, y: relY },
            );
        }

        if (!tooltipVisible) {
          return { status: "empty" };
        }

        clipboard.writeText("");
        await this.cursor.copyItem();
        const copied = await pollClipboardForItem();
        if (!copied) {
          return { status: "copy-failed" };
        }
        return { status: "item", text: copied };
      };

      if (!this.footprintIndex) {
        this.footprintIndex = loadItemFootprintIndex(this.language);
      }

      const scanRes = await scanOccupiedStashCells({
        occupied,
        gridSize,
        probeCell,
        footprintIndex: this.footprintIndex,
        onProgress: (progress) => this.emitProgress(progress),
        isCancelled: () => this.cancelRequested,
        maxConsecutiveEmptyCopies: MAX_CONSECUTIVE_EMPTY_COPIES,
      });

      items.push(...scanRes.items);
      if (scanRes.cancelled) {
        this.cancelRequested = true;
      }
      if (scanRes.abortReason) {
        cancelReason = scanRes.abortReason;
      }

      this.emitResult({
        cancelled: this.cancelRequested,
        gridSize,
        region: normalizedRegion,
        items,
        elapsedMs: Date.now() - t0,
        error: this.cancelRequested ? cancelReason : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.write(`warn [StashScanner] Snapshot failed: ${msg}`);
      this.emitResult({
        cancelled: true,
        gridSize,
        region: normalizedRegion,
        items,
        elapsedMs: Date.now() - t0,
        error: msg,
      });
    } finally {
      uIOhook.off("keydown", onKeydown);
      this.poeWindow.off("active-change", onActiveChange);
      try {
        await this.cursor.releaseModifiers();
      } catch {
        // ignore
      }
      if (savedCursor) {
        try {
          await this.cursor.setPos(savedCursor.x, savedCursor.y);
        } catch {
          // ignore
        }
      }
      if (hasSavedClipboard) {
        try {
          clipboard.writeText(savedClipboard);
        } catch {
          // ignore
        }
      }
      this.scanning = false;
      this.cancelRequested = false;
    }
  }

  private emitProgress(progress: StashSnapshotProgress): void {
    this.server.sendEventTo("broadcast", {
      name: "MAIN->OVERLAY::stash-snapshot-progress",
      payload: progress,
    });
  }

  private emitResult(result: StashSnapshotResult): void {
    this.server.sendEventTo("broadcast", {
      name: "MAIN->OVERLAY::stash-snapshot-result",
      payload: result,
    });
  }
}

async function pollClipboardForItem(): Promise<string | null> {
  let elapsed = 0;
  while (elapsed < CLIPBOARD_POLL_LIMIT_MS) {
    await sleep(CLIPBOARD_POLL_MS);
    elapsed += CLIPBOARD_POLL_MS;
    const text = clipboard.readText();
    if (isPoeItemText(text)) {
      return text;
    }
  }
  return null;
}

function isPoeItemText(text: string): boolean {
  return ITEM_PREFIXES.some((prefix) => text.startsWith(prefix));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
