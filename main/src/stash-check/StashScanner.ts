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

const ITEM_PREFIXES = [
  "Item Class: ",
  "Rarity: ",
  "Класс предмета: ",
  "Редкость: ",
  "Classe d'objet: ",
  "Rareté: ",
  "Gegenstandsklasse: ",
  "Seltenheit: ",
  "Classe do Item: ",
  "Raridade: ",
  "Clase de objeto: ",
  "Rareza: ",
  "ชนิดไอเทม: ",
  "아이템 종류: ",
  "아이템 희귀도: ",
  "物品種類: ",
  "稀有度: ",
  "物品类别: ",
  "アイテムクラス: ",
  "レアリティ: ",
];

/**
 * Guaranteed minimum inventory footprints (col × row) derived from PoE 2 items.ndjson.
 * Only marks slots that every item in the class is guaranteed to occupy so neighboring
 * items are never skipped.
 */
const MIN_ITEM_FOOTPRINTS: Record<string, [number, number]> = {
  "Body Armours": [2, 3],
  Helmets: [2, 2],
  Gloves: [2, 2],
  Boots: [2, 2],
  Bucklers: [2, 2],
  Shields: [2, 3],
  Foci: [2, 3],
  Quivers: [2, 3],
  Belts: [2, 1],
  "Two Hand Swords": [2, 4],
  "Two Hand Axes": [2, 4],
  "Two Hand Maces": [2, 4],
  Bows: [2, 4],
  Crossbows: [2, 4],
  Warstaves: [2, 4],
  Quarterstaves: [2, 4],
  Staves: [1, 4],
  Spears: [1, 4],
  "One Hand Swords": [2, 3],
  "One Hand Axes": [2, 3],
  "One Hand Maces": [2, 3],
  Flails: [2, 3],
  Sceptres: [2, 3],
  Daggers: [1, 3],
  Wands: [1, 3],
  Talismans: [2, 2],
  "Trap Tools": [2, 2],
  "Life Flasks": [1, 2],
  "Mana Flasks": [1, 2],
};

/**
 * Variable-size multi-cell classes whose guaranteed minimum footprint in `MIN_ITEM_FOOTPRINTS`
 * is smaller than their possible max footprint. Only these classes check duplicate clipboard
 * text inside their max footprint rectangle so adjacent identical 1x1 items are never dropped.
 */
const VARIABLE_MULTICELL_MAX: Record<string, [number, number]> = {
  Wands: [2, 3],
  Shields: [2, 4],
  Relics: [4, 4],
};

export class StashScanner {
  private readonly cursor: WinCursorWorker;
  private config: StashCheckHostConfig = {
    gridMode: "auto",
    hoverDelayMs: DEFAULT_HOVER_DELAY_MS,
    customRegion: null,
  };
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

  updateConfig(cfg: StashCheckHostConfig | undefined): void {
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
      const visited = new Set<string>();
      const claimedCells = new Set<string>();
      const confirmedEmpty = new Set<string>();
      const seenMultiCell = new Map<string, { col: number; row: number }>();
      let lastExpectedCursor: CursorPoint | null = { x: neutralX, y: neutralY };
      let consecutiveEmptyCopies = 0;
      let scanned = 0;

      type ProbeOutcome =
        | { status: "cancelled" }
        | { status: "empty" }
        | { status: "copy-failed" }
        | { status: "item"; text: string };

      const probeCell = async (
        col: number,
        row: number,
      ): Promise<ProbeOutcome> => {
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

      for (const cell of occupied) {
        const key = `${cell.col},${cell.row}`;
        if (visited.has(key) || claimedCells.has(key)) {
          scanned++;
          continue;
        }

        const res = await probeCell(cell.col, cell.row);
        if (res.status === "cancelled") {
          break;
        }

        visited.add(key);
        scanned++;

        if (res.status === "empty") {
          confirmedEmpty.add(key);
          this.emitProgress({
            phase: "scanning",
            scanned,
            total: occupied.length,
            found: items.length,
          });
          continue;
        }

        if (res.status === "copy-failed") {
          consecutiveEmptyCopies++;
          if (consecutiveEmptyCopies >= MAX_CONSECUTIVE_EMPTY_COPIES) {
            this.cancelRequested = true;
            cancelReason =
              "Snapshot aborted: Ctrl+C did not copy hovered item text (check PoE 2 focus/keybinds)";
            break;
          }
          this.emitProgress({
            phase: "scanning",
            scanned,
            total: occupied.length,
            found: items.length,
          });
          continue;
        }

        consecutiveEmptyCopies = 0;
        const text = res.text;
        const itemClass = extractItemClass(text);
        const minFp =
          itemClass && itemClass in MIN_ITEM_FOOTPRINTS
            ? MIN_ITEM_FOOTPRINTS[itemClass]
            : null;
        const maxFp =
          itemClass && itemClass in VARIABLE_MULTICELL_MAX
            ? VARIABLE_MULTICELL_MAX[itemClass]
            : minFp;

        // Anchor true top-left corner for multi-cell items in case a dim corner cell
        // (e.g. diagonal bow top-left) was not visited first, preventing shifted/cascading boxes.
        let topCol = cell.col;
        let topRow = cell.row;
        if (maxFp && (maxFp[0] > 1 || maxFp[1] > 1)) {
          while (topCol > 0 && cell.col - topCol < maxFp[0] - 1) {
            const leftKey = `${topCol - 1},${topRow}`;
            if (claimedCells.has(leftKey) || confirmedEmpty.has(leftKey)) {
              break;
            }
            const leftRes = await probeCell(topCol - 1, topRow);
            if (leftRes.status === "cancelled") break;
            if (leftRes.status === "empty") {
              confirmedEmpty.add(leftKey);
              visited.add(leftKey);
              break;
            }
            if (leftRes.status === "item" && leftRes.text === text) {
              topCol--;
              continue;
            }
            break;
          }

          while (
            !this.cancelRequested &&
            topRow > 0 &&
            cell.row - topRow < maxFp[1] - 1
          ) {
            const upKey = `${topCol},${topRow - 1}`;
            if (claimedCells.has(upKey) || confirmedEmpty.has(upKey)) {
              break;
            }
            const upRes = await probeCell(topCol, topRow - 1);
            if (upRes.status === "cancelled") break;
            if (upRes.status === "empty") {
              confirmedEmpty.add(upKey);
              visited.add(upKey);
              break;
            }
            if (upRes.status === "item" && upRes.text === text) {
              topRow--;
              continue;
            }
            break;
          }

          if (this.cancelRequested) {
            break;
          }
        }

        let isDuplicate = claimedCells.has(`${topCol},${topRow}`);
        if (!isDuplicate && itemClass && itemClass in VARIABLE_MULTICELL_MAX) {
          const [maxW, maxH] = VARIABLE_MULTICELL_MAX[itemClass];
          const prev = seenMultiCell.get(text);
          if (
            prev &&
            topCol >= prev.col &&
            topCol < prev.col + maxW &&
            topRow >= prev.row &&
            topRow < prev.row + maxH
          ) {
            isDuplicate = true;
          } else {
            seenMultiCell.set(text, { col: topCol, row: topRow });
          }
        }

        claimedCells.add(key);
        if (!isDuplicate) {
          items.push({
            col: topCol,
            row: topRow,
            clipboard: text,
          });
          if (minFp) {
            const [minW, minH] = minFp;
            for (let dy = 0; dy < minH; dy++) {
              for (let dx = 0; dx < minW; dx++) {
                if (topCol + dx < gridSize && topRow + dy < gridSize) {
                  const k = `${topCol + dx},${topRow + dy}`;
                  visited.add(k);
                  claimedCells.add(k);
                }
              }
            }
          }
        }

        this.emitProgress({
          phase: "scanning",
          scanned,
          total: occupied.length,
          found: items.length,
        });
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

function extractItemClass(text: string): string | null {
  const m = text.match(/^Item Class:\s*(.+)$/m);
  return m ? m[1].trim() : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
