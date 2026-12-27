import type { StashGridRegion } from "../../../ipc/types";

export interface StashPixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StashCellCoord {
  col: number;
  row: number;
}

/**
 * Computes the pixel rectangle of PoE 2's left-anchored square stash grid.
 * Uses height-proportional defaults (`x=0.016*H, y=0.132*H, size=0.585*H`)
 * so 16:9 / 16:10 / 21:9 / 32:9 monitors work out of the box.
 */
export function computeStashGridRect(
  gameWidth: number,
  gameHeight: number,
  customRegion: StashGridRegion | null,
): StashPixelRect {
  const safeW = Math.max(1, Math.floor(gameWidth));
  const safeH = Math.max(1, Math.floor(gameHeight));

  if (customRegion && isValidRegion(customRegion)) {
    const rx = clampUnit(customRegion.x);
    const ry = clampUnit(customRegion.y);
    const rw = clampUnit(customRegion.width);
    const rh = clampUnit(customRegion.height);
    const x = clampInt(Math.round(rx * safeW), 0, safeW - 1);
    const y = clampInt(Math.round(ry * safeH), 0, safeH - 1);
    const maxW = safeW - x;
    const maxH = safeH - y;
    const width = clampInt(Math.round(rw * safeW), Math.min(48, maxW), maxW);
    const height = clampInt(Math.round(rh * safeH), Math.min(48, maxH), maxH);
    return { x, y, width, height };
  }

  const x = clampInt(Math.round(safeH * 0.016), 0, safeW - 1);
  const y = clampInt(Math.round(safeH * 0.132), 0, safeH - 1);
  const rawSize = Math.round(safeH * 0.585);
  const size = clampInt(rawSize, Math.min(48, safeW - x, safeH - y), Math.min(safeW - x, safeH - y));
  return { x, y, width: size, height: size };
}

export function rectToNormalizedRegion(
  rect: StashPixelRect,
  gameWidth: number,
  gameHeight: number,
): StashGridRegion {
  const safeW = Math.max(1, gameWidth);
  const safeH = Math.max(1, gameHeight);
  return {
    x: Number((rect.x / safeW).toFixed(5)),
    y: Number((rect.y / safeH).toFixed(5)),
    width: Number((rect.width / safeW).toFixed(5)),
    height: Number((rect.height / safeH).toFixed(5)),
  };
}

/**
 * Detects whether the stash grid inside `rect` is a standard 12x12 tab or a 24x24 quad tab
 * by measuring 1D edge-gradient energy specifically along the 12-line lattice vs the
 * odd intermediate 24-line lattice (horizontal and vertical).
 */
export function detectStashGridSize(
  fullBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
  rect: StashPixelRect,
  mode: "auto" | "12" | "24" = "auto",
): 12 | 24 {
  if (mode === "12") return 12;
  if (mode === "24") return 24;

  const w = Math.min(rect.width, fullWidth - rect.x);
  const h = Math.min(rect.height, fullHeight - rect.y);
  if (w < 96 || h < 96 || fullBgra.length < fullWidth * fullHeight * 4) {
    return 12;
  }

  const gradX = new Float64Array(w);
  const gradY = new Float64Array(h);

  // Sample rows/cols across the entire rectangle to average out item icons
  const yStep = Math.max(1, Math.floor(h / 120));
  let yCount = 0;
  for (let ry = 2; ry < h - 2; ry += yStep) {
    const rowOff = (rect.y + ry) * fullWidth * 4;
    let prevLuma = lumaAt(fullBgra, rowOff + rect.x * 4);
    for (let rx = 1; rx < w; rx++) {
      const luma = lumaAt(fullBgra, rowOff + (rect.x + rx) * 4);
      gradX[rx] += Math.abs(luma - prevLuma);
      prevLuma = luma;
    }
    yCount++;
  }
  if (yCount > 0) {
    for (let rx = 0; rx < w; rx++) gradX[rx] /= yCount;
  }

  const xStep = Math.max(1, Math.floor(w / 120));
  let xCount = 0;
  for (let rx = 2; rx < w - 2; rx += xStep) {
    const colByte = (rect.x + rx) * 4;
    let prevLuma = lumaAt(fullBgra, rect.y * fullWidth * 4 + colByte);
    for (let ry = 1; ry < h; ry++) {
      const luma = lumaAt(fullBgra, (rect.y + ry) * fullWidth * 4 + colByte);
      gradY[ry] += Math.abs(luma - prevLuma);
      prevLuma = luma;
    }
    xCount++;
  }
  if (xCount > 0) {
    for (let ry = 0; ry < h; ry++) gradY[ry] /= xCount;
  }

  const scoreX = compareLatticeEnergy(gradX, w);
  const scoreY = compareLatticeEnergy(gradY, h);
  const oddRatio = (scoreX.oddRatio + scoreY.oddRatio) * 0.5;
  const meanEven = (scoreX.evenMean + scoreY.evenMean) * 0.5;
  const meanBase = (scoreX.baseMean + scoreY.baseMean) * 0.5;

  // Quad tab: odd half-cell lines (1, 3, 5, ..., 23) have clear peaks well above baseline
  // and comparable to the even 12x12 lines (2, 4, ..., 22).
  const evenIsClear = meanEven > meanBase * 1.15 + 0.8;
  const oddIsPresent = oddRatio >= 0.62;
  const oddExceedsBase =
    (scoreX.oddMean + scoreY.oddMean) * 0.5 > meanBase * 1.18 + 0.6;

  return evenIsClear && oddIsPresent && oddExceedsBase ? 24 : 12;
}

/**
 * Classifies occupied stash cells via inner-cell luma/contrast relative to the dark empty
 * slot floor, skipping blank cells to drastically cut cursor-hover capture time.
 */
export function detectOccupiedCells(
  fullBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
  rect: StashPixelRect,
  gridSize: 12 | 24,
): StashCellCoord[] {
  const cellW = rect.width / gridSize;
  const cellH = rect.height / gridSize;
  if (
    cellW < 4 ||
    cellH < 4 ||
    fullBgra.length < fullWidth * fullHeight * 4
  ) {
    return [];
  }

  interface CellStats {
    col: number;
    row: number;
    meanLuma: number;
    stdLuma: number;
    brightFrac: number;
    colorSpread: number;
  }

  const stats: CellStats[] = [];
  for (let row = 0; row < gridSize; row++) {
    const y0 = clampInt(
      Math.floor(rect.y + (row + 0.16) * cellH),
      0,
      fullHeight - 1,
    );
    const y1 = clampInt(
      Math.ceil(rect.y + (row + 0.84) * cellH),
      y0 + 1,
      fullHeight,
    );

    for (let col = 0; col < gridSize; col++) {
      const x0 = clampInt(
        Math.floor(rect.x + (col + 0.16) * cellW),
        0,
        fullWidth - 1,
      );
      const x1 = clampInt(
        Math.ceil(rect.x + (col + 0.84) * cellW),
        x0 + 1,
        fullWidth,
      );

      const stepX = Math.max(1, Math.floor((x1 - x0) / 10));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 10));

      let sum = 0;
      let sumSq = 0;
      let bright = 0;
      let chromaSum = 0;
      let count = 0;

      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * fullWidth * 4;
        for (let x = x0; x < x1; x += stepX) {
          const off = rowOff + x * 4;
          const b = fullBgra[off];
          const g = fullBgra[off + 1];
          const r = fullBgra[off + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
          const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
          sum += luma;
          sumSq += luma * luma;
          chromaSum += maxC - minC;
          if (luma >= 38) bright++;
          count++;
        }
      }

      if (count === 0) continue;
      const meanLuma = sum / count;
      const variance = Math.max(0, sumSq / count - meanLuma * meanLuma);
      stats.push({
        col,
        row,
        meanLuma,
        stdLuma: Math.sqrt(variance),
        brightFrac: bright / count,
        colorSpread: chromaSum / count,
      });
    }
  }

  if (stats.length === 0) return [];

  // Estimate dark empty-slot floor from bottom 15th percentile (clamped for full/empty tabs)
  const sortedMeans = stats.map((s) => s.meanLuma).sort((a, b) => a - b);
  const sortedStds = stats.map((s) => s.stdLuma).sort((a, b) => a - b);
  const p15Idx = Math.floor(stats.length * 0.15);
  const floorMean = Math.min(24, sortedMeans[p15Idx]);
  const floorStd = Math.min(10, sortedStds[p15Idx]);

  const meanThreshold = floorMean + 10;
  const stdThreshold = floorStd + 7;

  const occupied: StashCellCoord[] = [];
  for (const s of stats) {
    const isOccupied =
      s.meanLuma >= meanThreshold ||
      s.stdLuma >= stdThreshold ||
      s.brightFrac >= 0.14 ||
      s.colorSpread >= 14;
    if (isOccupied) {
      occupied.push({ col: s.col, row: s.row });
    }
  }

  // Already in top-left order (row asc, col asc)
  return occupied;
}

function compareLatticeEnergy(
  grad: Float64Array,
  length: number,
): { evenMean: number; oddMean: number; baseMean: number; oddRatio: number } {
  const halfWin = Math.max(1, Math.min(3, Math.floor(length / 96)));

  const peakNear = (center: number) => {
    const i0 = Math.max(1, Math.round(center) - halfWin);
    const i1 = Math.min(length - 2, Math.round(center) + halfWin);
    let best = 0;
    for (let i = i0; i <= i1; i++) {
      if (grad[i] > best) best = grad[i];
    }
    return best;
  };

  let evenSum = 0;
  let evenCount = 0;
  let oddSum = 0;
  let oddCount = 0;

  for (let k = 1; k < 24; k++) {
    const pos = (k * length) / 24;
    const p = peakNear(pos);
    if (k % 2 === 0) {
      evenSum += p;
      evenCount++;
    } else {
      oddSum += p;
      oddCount++;
    }
  }

  // Midpoint baseline between 24-grid lines (quarter-cell centers, never on a real line)
  let baseSum = 0;
  let baseCount = 0;
  for (let k = 0; k < 24; k++) {
    const pos = ((k + 0.5) * length) / 24;
    baseSum += grad[clampInt(Math.round(pos), 1, length - 2)];
    baseCount++;
  }

  const evenMean = evenCount > 0 ? evenSum / evenCount : 0;
  const oddMean = oddCount > 0 ? oddSum / oddCount : 0;
  const baseMean = baseCount > 0 ? baseSum / baseCount : 0;
  const evenLift = Math.max(0.01, evenMean - baseMean);
  const oddLift = Math.max(0, oddMean - baseMean);

  return {
    evenMean,
    oddMean,
    baseMean,
    oddRatio: evenMean > baseMean + 0.5 ? oddLift / evenLift : 0,
  };
}

function lumaAt(bgra: Buffer, offset: number): number {
  return (
    0.299 * bgra[offset + 2] +
    0.587 * bgra[offset + 1] +
    0.114 * bgra[offset]
  );
}

function isValidRegion(r: StashGridRegion): boolean {
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height) &&
    r.width > 0.05 &&
    r.height > 0.05
  );
}

function clampUnit(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function clampInt(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
