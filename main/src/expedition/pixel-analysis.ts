import type { ExpeditionCaptureRegion } from "../../../ipc/types";

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrLineBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RowGildedDetection {
  centerY: number;
  rowTop: number;
  rowBottom: number;
  gildedIndices: number[];
  detectedTileCount: number;
}

export interface PanelLayoutMetrics {
  stripLeft: number;
  rowPitch: number;
}

/**
 * Computes the pixel capture rectangle for PoE 2's left-anchored Runeshape Combinations panel.
 * Scales proportionally with game window height so 16:9, 16:10, 21:9, and 32:9 screens all work
 * without manual calibration. Users can optionally override via `customRegion`.
 */
export function computeCaptureRect(
  gameWidth: number,
  gameHeight: number,
  customRegion: ExpeditionCaptureRegion | null,
): PixelRect {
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
    const width = clampInt(Math.round(rw * safeW), Math.min(32, maxW), maxW);
    const height = clampInt(Math.round(rh * safeH), Math.min(32, maxH), maxH);
    return { x, y, width, height };
  }

  // Left parchment book scales with viewport height (~58% of height wide, top ~3%..91%).
  const y = clampInt(Math.round(safeH * 0.03), 0, safeH - 1);
  const height = clampInt(Math.round(safeH * 0.88), 32, safeH - y);
  const width = clampInt(Math.round(safeH * 0.6), 32, safeW);
  return { x: 0, y, width, height };
}

/**
 * Crops a top-down 32-bpp BGRA frame to `rect` and computes a fast sampled FNV-1a hash
 * (quantized slightly to tolerate subtle animated background shimmer).
 */
export function cropBgraWithHash(
  fullBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
  rect: PixelRect,
): { data: Buffer; width: number; height: number; hash: number } {
  const x0 = clampInt(rect.x, 0, Math.max(0, fullWidth - 1));
  const y0 = clampInt(rect.y, 0, Math.max(0, fullHeight - 1));
  const width = clampInt(rect.width, 1, fullWidth - x0);
  const height = clampInt(rect.height, 1, fullHeight - y0);

  const out = Buffer.allocUnsafe(width * height * 4);
  const srcStride = fullWidth * 4;
  const dstStride = width * 4;

  for (let row = 0; row < height; row++) {
    const srcStart = (y0 + row) * srcStride + x0 * 4;
    fullBgra.copy(out, row * dstStride, srcStart, srcStart + dstStride);
  }

  // Sample a coarse grid (~60x45 points) with 4-bit color quantization for sub-ms change detection.
  const stepX = Math.max(2, Math.floor(width / 64));
  const stepY = Math.max(2, Math.floor(height / 48));
  let hash = 0x811c9dc5;
  for (let y = 0; y < height; y += stepY) {
    const rowOff = y * dstStride;
    for (let x = 0; x < width; x += stepX) {
      const off = rowOff + x * 4;
      const b = out[off] >> 4;
      const g = out[off + 1] >> 4;
      const r = out[off + 2] >> 4;
      const packed = (r << 8) | (g << 4) | b;
      hash ^= packed;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }

  return { data: out, width, height, hash };
}

/**
 * Checks whether a BGRA pixel matches PoE 2's warm cream/tan parchment book & row strip palette.
 * Allows bright ivory/cream rows up to R=255 so high UI brightness / HDR monitors match cleanly.
 */
export function isParchmentPixel(b: number, g: number, r: number): boolean {
  if (r < 95) return false;
  if (r < g || g < b) return false;
  const rb = r - b;
  const gb = g - b;
  const rg = r - g;
  if (rb < 10 || rb > 92) return false;
  if (gb < 4 || rg > 54) return false;
  const sat = rb / r;
  return sat >= 0.05 && sat <= 0.5;
}

/**
 * Checks whether a BGRA pixel matches the bright golden succession cage drawn around gilded runes.
 * Uses saturation >= 0.34 and value >= 0.65 across hue [32, 62] to reliably detect bright gold
 * vertical cage frames across varying UI brightness / HDR settings while staying distinct from
 * plain warm parchment.
 */
export function isGildedGoldPixel(b: number, g: number, r: number): boolean {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  if (max < 165) return false; // V >= ~0.65
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const delta = max - min;
  if (delta === 0) return false;
  const sat = delta / max;
  if (sat < 0.34) return false;

  // Hue must be in warm gold/yellow range [32 deg, 62 deg], where r is max and g >= b.
  if (r !== max || g < b) return false;
  const hue = (60 * (g - b)) / delta;
  return hue >= 32 && hue <= 62;
}

/**
 * Fast sub-millisecond pre-gate for auto-polling mode.
 * Returns true only when a substantial warm parchment panel is present in the captured crop,
 * preventing WinRT OCR from ever running during normal combat/mapping.
 */
export function hasParchmentPanel(
  cropBgra: Buffer,
  width: number,
  height: number,
  minWarmRatio = 0.2,
): boolean {
  if (width < 40 || height < 40) return false;
  const stride = width * 4;
  // Focus on the interior region where the parchment book sits (skipping thin outer margins).
  const xStart = Math.floor(width * 0.05);
  const xEnd = Math.floor(width * 0.85);
  const yStart = Math.floor(height * 0.08);
  const yEnd = Math.floor(height * 0.82);

  const stepX = Math.max(4, Math.floor((xEnd - xStart) / 36));
  const stepY = Math.max(4, Math.floor((yEnd - yStart) / 36));

  let total = 0;
  let warm = 0;
  for (let y = yStart; y < yEnd; y += stepY) {
    const rowOff = y * stride;
    for (let x = xStart; x < xEnd; x += stepX) {
      const off = rowOff + x * 4;
      total++;
      if (isParchmentPixel(cropBgra[off], cropBgra[off + 1], cropBgra[off + 2])) {
        warm++;
      }
    }
  }

  return total > 0 && warm / total >= minWarmRatio;
}

/**
 * Downscales a BGRA image cleanly when width or height exceeds `maxDim`
 * (Windows WinRT OcrEngine enforces MaxImageDimension, typically 2600px).
 * Returns original buffer with `scale = 1` when already within bounds.
 */
export function downscaleBgraIfNeeded(
  bgra: Buffer,
  width: number,
  height: number,
  maxDim = 2400,
): { data: Buffer; width: number; height: number; scale: number } {
  const maxSide = Math.max(width, height);
  if (maxSide <= maxDim) {
    return { data: bgra, width, height, scale: 1 };
  }
  const scale = maxDim / maxSide;
  const outW = Math.max(1, Math.floor(width * scale));
  const outH = Math.max(1, Math.floor(height * scale));
  const out = Buffer.allocUnsafe(outW * outH * 4);
  const srcStride = width * 4;
  const dstStride = outW * 4;

  for (let y = 0; y < outH; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    const srcRow = sy * srcStride;
    const dstRow = y * dstStride;
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const sOff = srcRow + sx * 4;
      const dOff = dstRow + x * 4;
      out[dOff] = bgra[sOff];
      out[dOff + 1] = bgra[sOff + 1];
      out[dOff + 2] = bgra[sOff + 2];
      out[dOff + 3] = bgra[sOff + 3];
    }
  }

  return { data: out, width: outW, height: outH, scale };
}

/**
 * Prepends an uncompressed 54-byte top-down 32-bpp BMP header to raw BGRA pixels in RAM.
 */
export function encodeTopDownBgraBmp(
  bgra: Buffer,
  width: number,
  height: number,
): Buffer {
  const fileSize = 54 + bgra.length;
  const buf = Buffer.allocUnsafe(fileSize);
  buf.fill(0, 0, 54);
  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10); // pixel data offset
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER size
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(-height, 22); // negative height = top-down
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(32, 28); // bpp
  bgra.copy(buf, 54);
  return buf;
}

/**
 * Measures the right visual edge of the parchment book panel inside the crop
 * so overlay cards align cleanly right beside the book border across all aspect ratios.
 */
export function findParchmentRightEdge(
  cropBgra: Buffer,
  width: number,
  height: number,
  lines: OcrLineBox[],
): number {
  if (lines.length === 0) return Math.round(width * 0.85);
  const stride = width * 4;
  const maxTextRight = Math.max(...lines.map((l) => l.x + l.width));

  // Scan rightwards from maxTextRight across the y-centers of detected lines until parchment ends.
  const scanStart = clampInt(Math.round(maxTextRight + 4), 0, width - 1);
  const scanLimit = Math.min(width - 1, Math.round(maxTextRight + width * 0.22));
  const sampleYs = lines
    .slice(0, 8)
    .map((l) => clampInt(Math.round(l.y + l.height * 0.5), 0, height - 1));

  let lastWarmX = scanStart;
  let consecutiveDark = 0;
  for (let x = scanStart; x <= scanLimit; x++) {
    let warmCount = 0;
    for (const y of sampleYs) {
      const off = y * stride + x * 4;
      const b = cropBgra[off];
      const g = cropBgra[off + 1];
      const r = cropBgra[off + 2];
      // Include the slightly darker tan/brown book frame edge as still part of the panel.
      if (isParchmentPixel(b, g, r) || (r >= 78 && r > b + 12 && g >= b + 6)) {
        warmCount++;
      }
    }
    if (warmCount >= Math.max(1, Math.ceil(sampleYs.length * 0.35))) {
      lastWarmX = x;
      consecutiveDark = 0;
    } else {
      consecutiveDark++;
      if (consecutiveDark >= 10) break;
    }
  }

  return Math.min(width - 1, lastWarmX + 6);
}

/**
 * Checks whether an OCR line sits inside a warm parchment reward strip (filters out stray
 * HUD labels like "Reserved" / "Life" below the Runeshape Combinations book).
 */
export function isLineOnParchment(
  cropBgra: Buffer,
  width: number,
  height: number,
  line: OcrLineBox,
): boolean {
  const stride = width * 4;
  const x0 = clampInt(Math.round(line.x - 4), 0, width - 1);
  const x1 = clampInt(Math.round(line.x + line.width + 4), x0, width - 1);
  const yAbove = clampInt(Math.round(line.y - 3), 0, height - 1);
  const yMid = clampInt(Math.round(line.y + line.height * 0.5), 0, height - 1);
  const yBelow = clampInt(Math.round(line.y + line.height + 3), 0, height - 1);
  const ys = [yAbove, yMid, yBelow];

  let total = 0;
  let warm = 0;
  const samples = 10;
  for (const y of ys) {
    const rowOff = y * stride;
    for (let i = 0; i < samples; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / (samples - 1));
      const off = rowOff + x * 4;
      total++;
      if (isParchmentPixel(cropBgra[off], cropBgra[off + 1], cropBgra[off + 2])) {
        warm++;
      }
    }
  }
  return total > 0 && warm / total >= 0.35;
}

/**
 * Computes scale-invariant layout metrics (`stripLeft` and `rowPitch`) directly from the
 * detected OCR lines and the sharp dark-book-margin -> warm-parchment left edge.
 */
export function estimatePanelLayout(
  cropBgra: Buffer,
  width: number,
  height: number,
  lines: readonly OcrLineBox[],
): PanelLayoutMetrics {
  // 1. Estimate rowPitch from median spacing between consecutive OCR line centers
  const deltas: number[] = [];
  const centers = lines.map((l) => l.y + l.height * 0.5).sort((a, b) => a - b);
  const maxSingleRowGap = Math.max(24, height * 0.14);
  for (let i = 1; i < centers.length; i++) {
    const d = centers[i] - centers[i - 1];
    if (d >= 16 && d <= maxSingleRowGap) {
      deltas.push(d);
    }
  }
  let rowPitch: number;
  if (deltas.length > 0) {
    deltas.sort((a, b) => a - b);
    rowPitch = deltas[Math.floor(deltas.length / 2)];
  } else {
    const avgH =
      lines.length > 0
        ? lines.reduce((sum, l) => sum + l.height, 0) / lines.length
        : 14;
    rowPitch = Math.max(24, Math.round(avgH * 2.55));
  }

  // 2. Measure stripLeft (transition from dark book left border into warm parchment strip)
  const stride = width * 4;
  const maxScanX = Math.min(width - 1, Math.round(width * 0.32));
  const leftEdges: number[] = [];

  for (const line of lines.slice(0, 8)) {
    const cy = clampInt(Math.round(line.y + line.height * 0.45), 2, height - 3);
    const halfSpan = Math.max(4, Math.round(rowPitch * 0.25));
    const y0 = Math.max(0, cy - halfSpan);
    const y1 = Math.min(height - 1, cy + halfSpan);
    const sampleCount = Math.max(1, y1 - y0 + 1);

    let sawDarkBookMargin = false;
    for (let x = 2; x < maxScanX; x++) {
      let dark = 0;
      let warm = 0;
      for (let y = y0; y <= y1; y++) {
        const off = y * stride + x * 4;
        const b = cropBgra[off];
        const g = cropBgra[off + 1];
        const r = cropBgra[off + 2];
        const lum = (r * 3 + g * 6 + b) / 10;
        if (lum < 115) dark++;
        if (isParchmentPixel(b, g, r)) warm++;
      }
      if (!sawDarkBookMargin) {
        if (dark / sampleCount >= 0.6) sawDarkBookMargin = true;
      } else if (warm / sampleCount >= 0.45) {
        leftEdges.push(x);
        break;
      }
    }
  }

  leftEdges.sort((a, b) => a - b);
  const stripLeft =
    leftEdges.length > 0
      ? leftEdges[Math.floor(leftEdges.length / 2)]
      : Math.round(width * 0.08);

  return { stripLeft, rowPitch };
}

/**
 * Detects which rune tile slots (0-based left-to-right) on a reward row carry the gilded
 * golden succession cage using a brightness-immune paired vertical gold-bar detector.
 *
 * A real gilded cage always renders TWO tall vertical bright-gold bars separated horizontally
 * by ~1 tile width (~0.65..0.96 * rowPitch). Non-gilded Opulent runes only have sparse gold
 * glyph strokes in the interior and never form a paired full-height vertical bar pair.
 *
 * Anchors `centerY` directly to the OCR text line center so cards never overshoot into the
 * header or neighboring rows on bright / HDR displays.
 */
export function detectRowGildedTiles(
  cropBgra: Buffer,
  width: number,
  height: number,
  line: OcrLineBox,
  panelRightX: number,
  layout?: PanelLayoutMetrics,
  prevLineBottomY?: number,
): RowGildedDetection {
  const stride = width * 4;
  const rowPitch =
    layout?.rowPitch ?? Math.max(24, Math.round(line.height * 2.55));
  const stripLeft =
    layout?.stripLeft ?? estimatePanelLayout(cropBgra, width, height, [line]).stripLeft;

  // Exact vertical anchor locked directly to the OCR reward text pixels (±1.5px across all rows)
  const centerY = line.y + line.height * 0.45;
  const halfRow = rowPitch * 0.48;
  const rowTop = clampInt(Math.round(centerY - halfRow), 0, height - 1);
  const rowBottom = clampInt(Math.round(centerY + halfRow), rowTop, height - 1);

  // 1. Primary scan: single-line row icon strip immediately left of the OCR reward text
  const halfTile = Math.max(6, Math.round(rowPitch * 0.36));
  const singleY0 = clampInt(Math.round(centerY - halfTile), 0, height - 1);
  const singleY1 = clampInt(Math.round(centerY + halfTile), singleY0, height - 1);
  const singleMaxX = clampInt(Math.round(line.x - 2), stripLeft, width - 1);

  let gildedIndices = findGildedSlotsInBand(
    cropBgra,
    stride,
    width,
    stripLeft,
    singleMaxX,
    singleY0,
    singleY1,
    rowPitch,
  );

  // 2. Wrapped 2-line row fallback (6-10 runes spanning full row width above the text):
  //    scan the band directly above the text only if no previous reward row occupies it.
  if (gildedIndices.length === 0) {
    const upperCenterY = centerY - rowPitch * 0.92;
    const upperY0 = clampInt(Math.round(upperCenterY - halfTile), 0, height - 1);
    const upperY1 = clampInt(Math.round(upperCenterY + halfTile), upperY0, height - 1);
    const hasSpaceAbove =
      prevLineBottomY === undefined || upperY0 > prevLineBottomY + 4;
    if (hasSpaceAbove && upperY1 < line.y - 2) {
      const wrapMaxX = clampInt(Math.round(panelRightX - 6), stripLeft, width - 1);
      gildedIndices = findGildedSlotsInBand(
        cropBgra,
        stride,
        width,
        stripLeft,
        wrapMaxX,
        upperY0,
        upperY1,
        rowPitch,
      );
    }
  }

  return {
    centerY,
    rowTop,
    rowBottom,
    gildedIndices,
    // Geometric grid maps gilded cages directly to absolute 0-based slots without depending
    // on fragile dark-border plate counting.
    detectedTileCount: 0,
  };
}

function findGildedSlotsInBand(
  bgra: Buffer,
  stride: number,
  width: number,
  stripLeft: number,
  maxX: number,
  y0: number,
  y1: number,
  rowPitch: number,
): number[] {
  const xStart = clampInt(Math.floor(stripLeft), 0, width - 1);
  const xEnd = clampInt(Math.ceil(maxX), xStart, width - 1);
  const spanY = y1 - y0 + 1;
  if (spanY < 8 || xEnd - xStart < rowPitch * 0.7) return [];

  // Per-column vertical gold pixel density
  const colCount = xEnd - xStart + 1;
  const colGold = new Float32Array(colCount);
  for (let i = 0; i < colCount; i++) {
    const x = xStart + i;
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      const off = y * stride + x * 4;
      if (isGildedGoldPixel(bgra[off], bgra[off + 1], bgra[off + 2])) {
        hits++;
      }
    }
    colGold[i] = hits / spanY;
  }

  // Extract contiguous vertical gold bar peaks (tall vertical edges of the gilded cage)
  const bars: Array<{ x: number; v: number }> = [];
  let idx = 0;
  while (idx < colCount) {
    if (colGold[idx] >= 0.34) {
      let bestX = xStart + idx;
      let bestV = colGold[idx];
      let j = idx;
      while (j + 1 < colCount && colGold[j + 1] >= 0.28) {
        j++;
        if (colGold[j] > bestV) {
          bestV = colGold[j];
          bestX = xStart + j;
        }
      }
      bars.push({ x: bestX, v: bestV });
      idx = j + 1;
    } else {
      idx++;
    }
  }

  // Pair left + right cage bars separated by ~1 rune plate width (0.65..0.96 * rowPitch)
  const minCageW = rowPitch * 0.65;
  const maxCageW = rowPitch * 0.96;
  const tileStride = rowPitch * 0.855;
  const firstTileLeft = stripLeft + rowPitch * 0.13;

  const slots = new Set<number>();
  let i = 0;
  while (i < bars.length) {
    const left = bars[i];
    let paired = false;
    for (let j = i + 1; j < bars.length; j++) {
      const right = bars[j];
      const w = right.x - left.x;
      if (w < minCageW) continue;
      if (w > maxCageW) break;
      const hi = Math.max(left.v, right.v);
      const lo = Math.min(left.v, right.v);
      if (hi >= 0.55 && lo >= 0.34 && left.v + right.v >= 1.0) {
        const cageCenterX = (left.x + right.x) * 0.5;
        const slot = Math.round(
          (cageCenterX - (firstTileLeft + tileStride * 0.45)) / tileStride,
        );
        if (slot >= 0 && slot <= 9) {
          slots.add(slot);
        }
        i = j + 1;
        paired = true;
        break;
      }
    }
    if (!paired) i++;
  }

  return Array.from(slots).sort((a, b) => a - b);
}

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

function clampUnit(val: number): number {
  if (!Number.isFinite(val)) return 0;
  if (val < 0) return 0;
  if (val > 1) return 1;
  return val;
}

function isValidRegion(region: ExpeditionCaptureRegion): boolean {
  return (
    Number.isFinite(region.x) &&
    Number.isFinite(region.y) &&
    Number.isFinite(region.width) &&
    Number.isFinite(region.height) &&
    region.width > 0 &&
    region.height > 0
  );
}
