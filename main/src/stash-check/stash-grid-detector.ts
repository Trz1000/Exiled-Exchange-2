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
  const size = clampInt(
    rawSize,
    Math.min(48, safeW - x, safeH - y),
    Math.min(safeW - x, safeH - y),
  );
  return { x, y, width: size, height: size };
}

/**
 * Automatically snaps the square stash grid rectangle to the 13 periodic horizontal/vertical
 * gridlines when no custom region is configured. Handles folder tabs (shifted Y) and slight
 * UI-scale differences across resolutions; falls back to `computeStashGridRect` if line lift
 * over midpoints is `< 1.18`.
 */
export function autoAlignStashGridRect(
  fullBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
  customRegion: StashGridRegion | null,
): StashPixelRect {
  const fallback = computeStashGridRect(fullWidth, fullHeight, customRegion);
  if (customRegion && isValidRegion(customRegion)) {
    return fallback;
  }
  if (
    fullWidth < 200 ||
    fullHeight < 200 ||
    fullBgra.length < fullWidth * fullHeight * 4
  ) {
    return fallback;
  }

  const minS = Math.round(0.51 * fullHeight);
  const maxS = Math.min(
    Math.round(0.62 * fullHeight),
    fullWidth - Math.round(0.01 * fullHeight),
    fullHeight - Math.round(0.09 * fullHeight),
  );
  const minX = Math.round(0.006 * fullHeight);
  const maxX = Math.min(Math.round(0.055 * fullHeight), fullWidth - minS - 2);
  const minY = Math.round(0.085 * fullHeight);
  const maxY = Math.min(Math.round(0.21 * fullHeight), fullHeight - minS - 2);

  if (maxS <= minS || maxX <= minX || maxY <= minY) {
    return fallback;
  }

  // Precompute averaged absolute 1D gradient profiles over the search band
  const roiX0 = Math.max(1, minX - 2);
  const roiX1 = Math.min(fullWidth - 2, maxX + maxS + 2);
  const roiY0 = Math.max(1, minY - 2);
  const roiY1 = Math.min(fullHeight - 2, maxY + maxS + 2);
  const roiW = roiX1 - roiX0 + 1;
  const roiH = roiY1 - roiY0 + 1;

  const gradX = new Float64Array(fullWidth);
  const gradY = new Float64Array(fullHeight);

  const yStep = Math.max(1, Math.floor(roiH / 96));
  let ySamples = 0;
  for (let y = roiY0; y <= roiY1; y += yStep) {
    const rowOff = y * fullWidth * 4;
    let prev = lumaAt(fullBgra, rowOff + (roiX0 - 1) * 4);
    for (let x = roiX0; x <= roiX1; x++) {
      const cur = lumaAt(fullBgra, rowOff + x * 4);
      gradX[x] += Math.abs(cur - prev);
      prev = cur;
    }
    ySamples++;
  }
  if (ySamples > 0) {
    for (let x = roiX0; x <= roiX1; x++) gradX[x] /= ySamples;
  }

  const xStep = Math.max(1, Math.floor(roiW / 96));
  let xSamples = 0;
  for (let x = roiX0; x <= roiX1; x += xStep) {
    const colByte = x * 4;
    let prev = lumaAt(fullBgra, (roiY0 - 1) * fullWidth * 4 + colByte);
    for (let y = roiY0; y <= roiY1; y++) {
      const cur = lumaAt(fullBgra, y * fullWidth * 4 + colByte);
      gradY[y] += Math.abs(cur - prev);
      prev = cur;
    }
    xSamples++;
  }
  if (xSamples > 0) {
    for (let y = roiY0; y <= roiY1; y++) gradY[y] /= xSamples;
  }

  // Smooth max-1px neighbor tolerance via 3-tap max into fast lookup arrays
  const softX = buildSoftGrad(gradX, fullWidth);
  const softY = buildSoftGrad(gradY, fullHeight);

  const evalAxis = (
    soft: Float64Array,
    raw: Float64Array,
    start: number,
    size: number,
    limit: number,
  ): { score: number; lift: number } => {
    let lineSum = 0;
    let midSum = 0;
    for (let k = 0; k <= 12; k++) {
      const p = clampInt(Math.round(start + (k * size) / 12), 1, limit - 2);
      lineSum += soft[p];
    }
    for (let k = 0; k < 12; k++) {
      const m = clampInt(
        Math.round(start + ((k + 0.5) * size) / 12),
        1,
        limit - 2,
      );
      midSum += raw[m];
    }
    const lineMean = lineSum / 13;
    const midMean = midSum / 12;
    return {
      score: lineMean - midMean,
      lift: midMean > 0.05 ? lineMean / midMean : lineMean > 0.8 ? 99 : 0,
    };
  };

  let bestScore = -Infinity;
  let bestLift = 0;
  let bestRect = fallback;

  // Coarse step-2 search over S, independently optimizing x0 and y0 for each S
  for (let s = minS; s <= maxS; s += 2) {
    const xEnd = Math.min(maxX, fullWidth - s - 2);
    const yEnd = Math.min(maxY, fullHeight - s - 2);
    if (xEnd < minX || yEnd < minY) continue;

    let bestX = minX;
    let bestXScore = -Infinity;
    let bestXLift = 0;
    for (let x0 = minX; x0 <= xEnd; x0 += 2) {
      const r = evalAxis(softX, gradX, x0, s, fullWidth);
      if (r.score > bestXScore) {
        bestXScore = r.score;
        bestXLift = r.lift;
        bestX = x0;
      }
    }

    let bestY = minY;
    let bestYScore = -Infinity;
    let bestYLift = 0;
    for (let y0 = minY; y0 <= yEnd; y0 += 2) {
      const r = evalAxis(softY, gradY, y0, s, fullHeight);
      if (r.score > bestYScore) {
        bestYScore = r.score;
        bestYLift = r.lift;
        bestY = y0;
      }
    }

    const combinedScore = bestXScore + bestYScore;
    const combinedLift = Math.min(bestXLift, bestYLift);
    if (combinedScore > bestScore) {
      bestScore = combinedScore;
      bestLift = combinedLift;
      bestRect = { x: bestX, y: bestY, width: s, height: s };
    }
  }

  // Refine 1px around the best candidate
  let finalRect = bestRect;
  let finalScore = bestScore;
  let finalLift = bestLift;
  for (let ds = -1; ds <= 1; ds++) {
    const s = bestRect.width + ds;
    if (s < minS || s > maxS) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const x0 = bestRect.x + dx;
      if (x0 < 0 || x0 + s >= fullWidth) continue;
      const rx = evalAxis(softX, gradX, x0, s, fullWidth);
      for (let dy = -1; dy <= 1; dy++) {
        const y0 = bestRect.y + dy;
        if (y0 < 0 || y0 + s >= fullHeight) continue;
        const ry = evalAxis(softY, gradY, y0, s, fullHeight);
        const sc = rx.score + ry.score;
        if (sc > finalScore) {
          finalScore = sc;
          finalLift = Math.min(rx.lift, ry.lift);
          finalRect = { x: x0, y: y0, width: s, height: s };
        }
      }
    }
  }

  return finalLift >= 1.18 ? finalRect : fallback;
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

  const evenIsClear = meanEven > meanBase * 1.15 + 0.8;
  const oddIsPresent = oddRatio >= 0.62;
  const oddExceedsBase =
    (scoreX.oddMean + scoreY.oddMean) * 0.5 > meanBase * 1.18 + 0.6;

  return evenIsClear && oddIsPresent && oddExceedsBase ? 24 : 12;
}

/**
 * Classifies occupied stash cells using relative interior contrast/color against the
 * quietest 10% empty-slot baseline (no hardcoded brightness floor, so HDR/bright monitors
 * do not falsely flag empty tiles as occupied).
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
    meanR: number;
    meanG: number;
    meanB: number;
    chroma: number;
    stdLuma: number;
    lumaRange: number;
  }

  const stats: CellStats[] = [];
  for (let row = 0; row < gridSize; row++) {
    const y0 = clampInt(
      Math.floor(rect.y + (row + 0.2) * cellH),
      0,
      fullHeight - 1,
    );
    const y1 = clampInt(
      Math.ceil(rect.y + (row + 0.8) * cellH),
      y0 + 1,
      fullHeight,
    );

    for (let col = 0; col < gridSize; col++) {
      const x0 = clampInt(
        Math.floor(rect.x + (col + 0.2) * cellW),
        0,
        fullWidth - 1,
      );
      const x1 = clampInt(
        Math.ceil(rect.x + (col + 0.8) * cellW),
        x0 + 1,
        fullWidth,
      );

      const stepX = Math.max(1, Math.floor((x1 - x0) / 10));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 10));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumL = 0;
      let sumLSq = 0;
      const lumas: number[] = [];

      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * fullWidth * 4;
        for (let x = x0; x < x1; x += stepX) {
          const off = rowOff + x * 4;
          const b = fullBgra[off];
          const g = fullBgra[off + 1];
          const r = fullBgra[off + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          sumR += r;
          sumG += g;
          sumB += b;
          sumL += luma;
          sumLSq += luma * luma;
          lumas.push(luma);
        }
      }

      const count = lumas.length;
      if (count === 0) continue;

      lumas.sort((a, b) => a - b);
      const p10 = lumas[Math.floor((count - 1) * 0.1)];
      const p90 = lumas[Math.floor((count - 1) * 0.9)];
      const meanR = sumR / count;
      const meanG = sumG / count;
      const meanB = sumB / count;
      const meanL = sumL / count;
      const variance = Math.max(0, sumLSq / count - meanL * meanL);
      const chroma =
        Math.max(meanR, meanG, meanB) - Math.min(meanR, meanG, meanB);

      stats.push({
        col,
        row,
        meanR,
        meanG,
        meanB,
        chroma,
        stdLuma: Math.sqrt(variance),
        lumaRange: p90 - p10,
      });
    }
  }

  if (stats.length === 0) return [];

  // Quietest & most neutral-grey 10% of cells represent the empty-slot background.
  // Weighting chroma prevents flat blue/red item corner tiles (e.g. diagonal bows, whose
  // uniform tint has lower luma std than empty clover tiles) from poisoning the background.
  const byQuietness = [...stats].sort(
    (a, b) =>
      a.chroma * 2.5 +
      a.stdLuma +
      a.lumaRange * 0.25 -
      (b.chroma * 2.5 + b.stdLuma + b.lumaRange * 0.25),
  );
  const bgCount = Math.max(1, Math.floor(byQuietness.length * 0.1));
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgChroma = 0;
  let bgStd = 0;
  let bgRange = 0;
  for (let i = 0; i < bgCount; i++) {
    bgR += byQuietness[i].meanR;
    bgG += byQuietness[i].meanG;
    bgB += byQuietness[i].meanB;
    bgChroma += byQuietness[i].chroma;
    bgStd += byQuietness[i].stdLuma;
    bgRange += byQuietness[i].lumaRange;
  }
  bgR /= bgCount;
  bgG /= bgCount;
  bgB /= bgCount;
  bgChroma = Math.min(6, bgChroma / bgCount);
  bgStd = Math.min(13, bgStd / bgCount);
  bgRange = Math.min(30, bgRange / bgCount);

  const rangeThreshold = bgRange + 20;
  const stdThreshold = bgStd + 8.5;
  const colorThreshold = 14;
  const chromaThreshold = bgChroma + 10;

  const occupied: StashCellCoord[] = [];
  for (const s of stats) {
    const colorDist = Math.hypot(
      s.meanR - bgR,
      s.meanG - bgG,
      s.meanB - bgB,
    );
    if (
      s.lumaRange >= rangeThreshold ||
      s.stdLuma >= stdThreshold ||
      colorDist >= colorThreshold ||
      s.chroma >= chromaThreshold
    ) {
      occupied.push({ col: s.col, row: s.row });
    }
  }

  return occupied;
}

/**
 * Verifies visually that moving the cursor onto a cell actually opened an item hover tooltip
 * before we ever press Ctrl+C. Checks both the static left stash sidebar and the zone to
 * the right of the cell (for rightmost columns whose tooltip extends outside the sidebar).
 */
export function hasHoverTooltip(
  baselineBgra: Buffer,
  hoverBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
  cellRect: StashPixelRect,
  cursorRelPos: { x: number; y: number },
): boolean {
  const expected = fullWidth * fullHeight * 4;
  if (
    baselineBgra.length < expected ||
    hoverBgra.length < expected ||
    fullWidth < 32 ||
    fullHeight < 32
  ) {
    return false;
  }

  const step = 8;
  const exclHalf = 26; // 52x52 box around cursor
  const cx0 = cursorRelPos.x - exclHalf;
  const cx1 = cursorRelPos.x + exclHalf;
  const cy0 = cursorRelPos.y - exclHalf;
  const cy1 = cursorRelPos.y + exclHalf;

  const inCursorBox = (x: number, y: number) =>
    x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1;

  // 1. Static left stash sidebar diff (handles tooltips inside the stash panel)
  const sidebarW = Math.min(fullWidth, Math.round(0.615 * fullHeight));
  const sidebarH = Math.min(fullHeight, Math.round(0.86 * fullHeight));
  let sidebarChanged = 0;
  for (let y = 0; y < sidebarH; y += step) {
    const rowOff = y * fullWidth * 4;
    for (let x = 0; x < sidebarW; x += step) {
      if (inCursorBox(x, y)) continue;
      const off = rowOff + x * 4;
      const diff =
        Math.abs(hoverBgra[off] - baselineBgra[off]) +
        Math.abs(hoverBgra[off + 1] - baselineBgra[off + 1]) +
        Math.abs(hoverBgra[off + 2] - baselineBgra[off + 2]);
      if (diff >= 36) {
        sidebarChanged++;
        if (sidebarChanged >= 22) return true;
      }
    }
  }

  // 2. Right-of-cell zone (handles rightmost columns whose tooltip extends over game world)
  const cellRight = cellRect.x + cellRect.width;
  const rx0 = clampInt(cellRight + 4, 0, fullWidth - 1);
  const rx1 = clampInt(
    cellRight + Math.round(0.3 * fullHeight),
    rx0,
    fullWidth - 1,
  );
  const ry0 = clampInt(
    cellRect.y - Math.round(0.25 * fullHeight),
    0,
    fullHeight - 1,
  );
  const ry1 = clampInt(
    cellRect.y + cellRect.height + Math.round(0.25 * fullHeight),
    ry0,
    fullHeight - 1,
  );

  let totalRight = 0;
  let darkRight = 0;
  let changed45 = 0;
  let darkChanged45 = 0;
  let brightChanged65 = 0;

  for (let y = ry0; y <= ry1; y += step) {
    const rowOff = y * fullWidth * 4;
    for (let x = rx0; x <= rx1; x += step) {
      if (inCursorBox(x, y)) continue;
      const off = rowOff + x * 4;
      const hb = hoverBgra[off];
      const hg = hoverBgra[off + 1];
      const hr = hoverBgra[off + 2];
      const hLuma = 0.299 * hr + 0.587 * hg + 0.114 * hb;
      const diff =
        Math.abs(hb - baselineBgra[off]) +
        Math.abs(hg - baselineBgra[off + 1]) +
        Math.abs(hr - baselineBgra[off + 2]);

      totalRight++;
      if (hLuma < 42) darkRight++;
      if (diff >= 45) {
        changed45++;
        if (hLuma < 42) darkChanged45++;
      }
      if (diff >= 65 && hLuma >= 85) brightChanged65++;
    }
  }

  if (changed45 >= 40 && darkChanged45 / changed45 >= 0.55) {
    return true;
  }
  if (totalRight > 0 && darkRight / totalRight >= 0.45 && brightChanged65 >= 14) {
    return true;
  }

  return false;
}

function buildSoftGrad(grad: Float64Array, len: number): Float64Array {
  const out = new Float64Array(len);
  for (let i = 1; i < len - 1; i++) {
    const a = grad[i - 1];
    const b = grad[i];
    const c = grad[i + 1];
    out[i] = a > b ? (a > c ? a : c) : b > c ? b : c;
  }
  return out;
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
