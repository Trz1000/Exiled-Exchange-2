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
  wrapped?: boolean;
}

export interface PanelLayoutMetrics {
  stripLeft: number;
  rowPitch: number;
}

export interface ParchmentCropAnalysis {
  warmRatio: number;
  upperWarmRatio: number;
  hdrIvoryRatio: number;
  /** Fraction of sampled horizontal rows in the book interior with >= 65% parchment/ivory */
  solidRowRatio: number;
  /** Fraction of sampled horizontal rows in the upper book with >= 70% parchment/ivory */
  upperSolidRowRatio: number;
  /** Minimum parchment/ivory ratio across the 4 quadrants of the book interior */
  minQuadRatio: number;
  /** Count of crisp straight horizontal dark row-strip dividers between bright parchment */
  horizontalDividers: number;
  allBlack: boolean;
  meanR: number;
  meanG: number;
  meanB: number;
}

/**
 * Detects a pure-black left pillarbox bar on super-ultrawide (>21:9 / 32:9+) displays
 * where PoE 2 renders centered with black sidebars. Returns 0 for normal aspect ratios.
 */
export function detectLeftPillarboxOffset(
  fullBgra: Buffer,
  fullWidth: number,
  fullHeight: number,
): number {
  const safeW = Math.floor(fullWidth);
  const safeH = Math.floor(fullHeight);
  if (safeW < 64 || safeH < 64 || safeW <= safeH * 2.15) return 0;

  const maxScanX = Math.floor((safeW - safeH * 1.7) / 2);
  if (maxScanX <= 0) return 0;

  const stride = safeW * 4;
  const sampleYs: number[] = [];
  const sampleCount = 12;
  for (let i = 0; i < sampleCount; i++) {
    const t = 0.15 + (0.7 * i) / (sampleCount - 1);
    sampleYs.push(clampInt(Math.round(safeH * t), 0, safeH - 1));
  }

  for (let x = 0; x <= maxScanX; x += 4) {
    let anyNonBlack = false;
    for (const y of sampleYs) {
      const off = y * stride + x * 4;
      if (
        fullBgra[off] > 5 ||
        fullBgra[off + 1] > 5 ||
        fullBgra[off + 2] > 5
      ) {
        anyNonBlack = true;
        break;
      }
    }
    if (anyNonBlack) {
      return x;
    }
  }

  return 0;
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
  pillarLeftX = 0,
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

  // Left parchment book scales with viewport height (~60% of height wide, top ~3%..91%).
  const x = clampInt(Math.round(pillarLeftX), 0, Math.max(0, safeW - 32));
  const y = clampInt(Math.round(safeH * 0.03), 0, safeH - 1);
  const height = clampInt(Math.round(safeH * 0.88), 32, safeH - y);
  const width = clampInt(Math.round(safeH * 0.6), 32, safeW - x);
  return { x, y, width, height };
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

  // Sample the interior book area (skipping top buff icons and right-side world animation)
  // with 3-bit color quantization to tolerate subtle background shimmer.
  const xStart = Math.floor(width * 0.06);
  const xEnd = Math.floor(width * 0.78);
  const yStart = Math.floor(height * 0.13);
  const yEnd = Math.floor(height * 0.84);
  const spanX = Math.max(1, xEnd - xStart);
  const spanY = Math.max(1, yEnd - yStart);
  const stepX = Math.max(2, Math.floor(spanX / 64));
  const stepY = Math.max(2, Math.floor(spanY / 48));
  let hash = 0x811c9dc5;
  for (let y = yStart; y < yEnd; y += stepY) {
    const rowOff = y * dstStride;
    for (let x = xStart; x < xEnd; x += stepX) {
      const off = rowOff + x * 4;
      const b = out[off] >> 5;
      const g = out[off + 1] >> 5;
      const r = out[off + 2] >> 5;
      const packed = (r << 6) | (g << 3) | b;
      hash ^= packed;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }

  return { data: out, width, height, hash };
}

/**
 * Computes a fast FNV-1a hash restricted to the parchment reward strip bounds (ignoring
 * outside world animations, buffs, and panel border shimmer).
 */
export function computeInteriorStripHash(
  cropBgra: Buffer,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const safeX0 = clampInt(Math.floor(x0), 0, Math.max(0, width - 1));
  const safeY0 = clampInt(Math.floor(y0), 0, Math.max(0, height - 1));
  const safeX1 = clampInt(Math.ceil(x1), safeX0, Math.max(0, width - 1));
  const safeY1 = clampInt(Math.ceil(y1), safeY0, Math.max(0, height - 1));
  const stride = width * 4;
  const stepX = Math.max(2, Math.floor((safeX1 - safeX0) / 48));
  const stepY = Math.max(2, Math.floor((safeY1 - safeY0) / 36));
  let hash = 0x811c9dc5;
  for (let y = safeY0; y <= safeY1; y += stepY) {
    const rowOff = y * stride;
    for (let x = safeX0; x <= safeX1; x += stepX) {
      const off = rowOff + x * 4;
      const b = cropBgra[off] >> 5;
      const g = cropBgra[off + 1] >> 5;
      const r = cropBgra[off + 2] >> 5;
      const packed = (r << 6) | (g << 3) | b;
      hash ^= packed;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return hash;
}

/**
 * Detects whether a dark item/rune hover tooltip is occluding any parchment reward row,
 * so the scanner avoids re-running OCR into corrupted/shifted text or slot bounds.
 */
export function hasDarkTooltipOcclusion(
  cropBgra: Buffer,
  width: number,
  height: number,
  stripLeft: number,
  stripRight: number,
  rowCentersY: readonly number[],
  rowPitch: number,
): boolean {
  const x0 = clampInt(Math.floor(stripLeft), 0, Math.max(0, width - 1));
  const x1 = clampInt(Math.ceil(stripRight), x0, Math.max(0, width - 1));
  const minRun = Math.max(48, Math.round(rowPitch * 1.1));
  if (x1 - x0 + 1 < minRun) return false;

  const stride = width * 4;
  for (const cy of rowCentersY) {
    const y0 = clampInt(Math.round(cy - 4), 0, height - 1);
    const y1 = clampInt(Math.round(cy + 4), y0, height - 1);
    const bandH = y1 - y0 + 1;
    let run = 0;
    for (let x = x0; x <= x1; x++) {
      let dark = 0;
      for (let y = y0; y <= y1; y++) {
        const off = y * stride + x * 4;
        const lum =
          (cropBgra[off + 2] * 3 + cropBgra[off + 1] * 6 + cropBgra[off]) / 10;
        if (lum < 68) dark++;
      }
      if (dark / bandH >= 0.6) {
        run++;
        if (run >= minRun) return true;
      } else {
        run = 0;
      }
    }
  }
  return false;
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
 * Checks whether a BGRA pixel matches HDR-clipped cream/ivory parchment where Windows GDI
 * BitBlt pushes bright parchment close to white (low R-B saturation).
 */
export function isHdrIvoryPixel(b: number, g: number, r: number): boolean {
  return (
    r >= 215 &&
    g >= 208 &&
    b >= 190 &&
    r >= g &&
    g >= b - 2 &&
    r - b <= 45
  );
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
 * Computes parchment & brightness diagnostics over the crop interior so auto-detect can
 * handle short 2-3 row panels, HDR-clipped parchment, and surface black/failed captures.
 */
export function analyzeParchmentCrop(
  cropBgra: Buffer,
  width: number,
  height: number,
): ParchmentCropAnalysis {
  if (width < 40 || height < 40) {
    return {
      warmRatio: 0,
      upperWarmRatio: 0,
      hdrIvoryRatio: 0,
      solidRowRatio: 0,
      upperSolidRowRatio: 0,
      minQuadRatio: 0,
      horizontalDividers: 0,
      allBlack: false,
      meanR: 0,
      meanG: 0,
      meanB: 0,
    };
  }
  const stride = width * 4;
  // Focus on the interior region where the parchment book sits (skipping thin outer margins).
  const xStart = Math.floor(width * 0.05);
  const xEnd = Math.floor(width * 0.85);
  const yStart = Math.floor(height * 0.08);
  const yEnd = Math.floor(height * 0.82);
  const upperYStart = Math.floor(height * 0.1);
  const upperYEnd = Math.floor(height * 0.48);

  const stepX = Math.max(4, Math.floor((xEnd - xStart) / 36));
  const stepY = Math.max(4, Math.floor((yEnd - yStart) / 36));

  let total = 0;
  let warm = 0;
  let hdrIvory = 0;
  let upperTotal = 0;
  let upperWarm = 0;
  let nonBlack = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  // Book-interior rectangular bounds for structural uniformity checks
  const bookX0 = Math.floor(width * 0.12);
  const bookX1 = Math.floor(width * 0.76);
  const bookY0 = Math.floor(height * 0.14);
  const bookY1 = Math.floor(height * 0.78);
  const bookMidX = Math.floor((bookX0 + bookX1) / 2);
  const bookMidY = Math.floor((bookY0 + bookY1) / 2);

  const quadHits = [0, 0, 0, 0];
  const quadTotals = [0, 0, 0, 0];
  let bookRows = 0;
  let solidRows = 0;
  let upperBookRows = 0;
  let upperSolidRows = 0;

  for (let y = yStart; y < yEnd; y += stepY) {
    const rowOff = y * stride;
    const inUpper = y >= upperYStart && y <= upperYEnd;
    const inBookY = y >= bookY0 && y < bookY1;
    let rowBookTot = 0;
    let rowBookHit = 0;

    for (let x = xStart; x < xEnd; x += stepX) {
      const off = rowOff + x * 4;
      const b = cropBgra[off];
      const g = cropBgra[off + 1];
      const r = cropBgra[off + 2];
      total++;
      sumR += r;
      sumG += g;
      sumB += b;
      if (r > 5 || g > 5 || b > 5) nonBlack++;
      const isWarm = isParchmentPixel(b, g, r);
      const isIvory = !isWarm && isHdrIvoryPixel(b, g, r);
      if (isWarm) {
        warm++;
      } else if (isIvory) {
        hdrIvory++;
      }
      if (inUpper) {
        upperTotal++;
        if (isWarm) upperWarm++;
      }
      if (inBookY && x >= bookX0 && x < bookX1) {
        const hit = isWarm || isIvory ? 1 : 0;
        rowBookTot++;
        rowBookHit += hit;
        const qIdx = (x >= bookMidX ? 1 : 0) + (y >= bookMidY ? 2 : 0);
        quadTotals[qIdx]++;
        quadHits[qIdx] += hit;
      }
    }

    if (rowBookTot > 0) {
      const frac = rowBookHit / rowBookTot;
      bookRows++;
      if (frac >= 0.65) solidRows++;
      if (inUpper) {
        upperBookRows++;
        if (frac >= 0.7) upperSolidRows++;
      }
    }
  }

  let minQuadRatio = 1;
  let hasQuad = false;
  for (let q = 0; q < 4; q++) {
    if (quadTotals[q] > 0) {
      hasQuad = true;
      const r = quadHits[q] / quadTotals[q];
      if (r < minQuadRatio) minQuadRatio = r;
    }
  }
  if (!hasQuad) minQuadRatio = 0;

  const horizontalDividers = countHorizontalRowDividers(cropBgra, width, height);

  return {
    warmRatio: total > 0 ? warm / total : 0,
    upperWarmRatio: upperTotal > 0 ? upperWarm / upperTotal : 0,
    hdrIvoryRatio: total > 0 ? hdrIvory / total : 0,
    solidRowRatio: bookRows > 0 ? solidRows / bookRows : 0,
    upperSolidRowRatio: upperBookRows > 0 ? upperSolidRows / upperBookRows : 0,
    minQuadRatio,
    horizontalDividers,
    allBlack: total > 0 && nonBlack === 0,
    meanR: total > 0 ? Math.round(sumR / total) : 0,
    meanG: total > 0 ? Math.round(sumG / total) : 0,
    meanB: total > 0 ? Math.round(sumB / total) : 0,
  };
}

/**
 * Counts crisp straight horizontal dark row-strip divider lines spanning the middle of the
 * book (`x in [25%..75%]`, `y in [12%..65%]`) bounded by bright parchment above and below.
 * Real Runeshape Combinations panels produce 2-9 dividers; sandy Atlas/desert terrain produces 0.
 */
function countHorizontalRowDividers(
  cropBgra: Buffer,
  width: number,
  height: number,
): number {
  const dx0 = Math.floor(width * 0.25);
  const dx1 = Math.floor(width * 0.75);
  const dy0 = Math.floor(height * 0.12);
  const dy1 = Math.floor(height * 0.65);
  const spanY = dy1 - dy0;
  if (dx1 - dx0 < 24 || spanY < 16) return 0;

  const stride = width * 4;
  const sampleCount = 24;
  const xs: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    xs.push(Math.round(dx0 + ((dx1 - dx0) * i) / (sampleCount - 1)));
  }

  const avgLum = new Float32Array(spanY);
  const darkFrac = new Float32Array(spanY);

  for (let i = 0; i < spanY; i++) {
    const rowOff = (dy0 + i) * stride;
    let sum = 0;
    let dark = 0;
    for (let j = 0; j < sampleCount; j++) {
      const off = rowOff + xs[j] * 4;
      const lum =
        (cropBgra[off + 2] * 3 + cropBgra[off + 1] * 6 + cropBgra[off]) / 10;
      sum += lum;
      if (lum < 158) dark++;
    }
    avgLum[i] = sum / sampleCount;
    darkFrac[i] = dark / sampleCount;
  }

  const minSpacing = Math.max(12, Math.floor(height * 0.025));
  let count = 0;
  let lastY = -minSpacing;

  for (let i = 4; i < spanY - 4; i++) {
    if (darkFrac[i] < 0.68) continue;
    const above = Math.max(avgLum[i - 4], avgLum[i - 3], avgLum[i - 2]);
    const below = Math.max(avgLum[i + 2], avgLum[i + 3], avgLum[i + 4]);
    if (above - avgLum[i] >= 22 && below - avgLum[i] >= 22) {
      if (i - lastY >= minSpacing) {
        count++;
        lastY = i;
      }
    }
  }

  return count;
}

/**
 * Strict structural gate for initial auto-open detection.
 * Rejects sandy/beige Atlas map terrain and desert combat backgrounds (which have patchy
 * warm color with 0 horizontal row dividers and low quadrant uniformity) while accepting
 * real Runeshape Combinations books across SDR, HDR, and custom regions.
 */
export function hasRuneshapeBookStructure(
  analysis: ParchmentCropAnalysis,
  isCustomRegion = false,
): boolean {
  if (analysis.allBlack) return false;
  if (analysis.warmRatio < 0.04) return false;
  const totalParchment = analysis.warmRatio + analysis.hdrIvoryRatio;

  // Path A: Full Runeshape Combinations parchment book fills all 4 interior quadrants cleanly
  // (Real books: total >= 0.72, minQuad >= 0.75, solidRow >= 0.85, dividers >= 2;
  //  Atlas desert: total <= 0.42, minQuad <= 0.35, solidRow <= 0.15, dividers = 0)
  const minTotal = isCustomRegion ? 0.4 : 0.48;
  const minQuad = isCustomRegion ? 0.35 : 0.45;
  if (
    totalParchment >= minTotal &&
    analysis.minQuadRatio >= minQuad &&
    (analysis.horizontalDividers >= 1 || analysis.solidRowRatio >= 0.7)
  ) {
    return true;
  }

  // Path B: Short / tightly cropped custom panel with multiple crisp horizontal row dividers
  if (
    analysis.horizontalDividers >= 2 &&
    analysis.upperSolidRowRatio >= 0.45
  ) {
    return true;
  }

  return false;
}

/**
 * Fast sub-millisecond pre-gate for auto-polling mode.
 * Returns true only when a substantial warm or HDR-ivory parchment panel is present in the
 * captured crop, preventing WinRT OCR from ever running during normal combat/mapping.
 */
export function hasParchmentPanel(
  cropBgra: Buffer,
  width: number,
  height: number,
  minWarmRatio = 0.16,
): boolean {
  const analysis = analyzeParchmentCrop(cropBgra, width, height);
  if (analysis.allBlack) return false;
  if (analysis.warmRatio >= minWarmRatio) return true;
  if (analysis.upperWarmRatio >= 0.24) return true;
  if (
    analysis.warmRatio + analysis.hdrIvoryRatio >= minWarmRatio &&
    analysis.warmRatio >= 0.04
  ) {
    return true;
  }
  return false;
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
 * Measures the right visual edge of the parchment book panel inside the crop by locating
 * the right edge of the cream/ivory reward strips (`stripRight`) on text-free upper-inner
 * bands and offsetting cleanly by `rowPitch * 1.03` to the outer book border.
 */
export function findParchmentRightEdge(
  cropBgra: Buffer,
  width: number,
  height: number,
  lines: OcrLineBox[],
  rowPitch?: number,
): number {
  if (lines.length === 0) return Math.round(width * 0.85);
  const stride = width * 4;
  const maxTextRight = Math.max(...lines.map((l) => l.x + l.width));

  let resolvedPitch = rowPitch;
  if (resolvedPitch === undefined || !Number.isFinite(resolvedPitch)) {
    resolvedPitch = estimateRowPitch(lines, height);
  }

  // Sample the text-free upper-inner strip band plus mid-band across the top rows
  // so dark glyph strokes and hover highlights do not prematurely stop the scan.
  const scanStart = clampInt(Math.round(maxTextRight + 2), 0, width - 1);
  const scanLimit = Math.min(width - 1, Math.round(maxTextRight + width * 0.25));
  const topLines = lines.slice(0, 8);
  const upperYs = topLines.map((l) =>
    clampInt(
      Math.round(l.y - Math.max(2, l.height * 0.18)),
      0,
      height - 1,
    ),
  );
  const midYs = topLines.map((l) =>
    clampInt(Math.round(l.y + l.height * 0.5), 0, height - 1),
  );

  let stripRight = scanStart;
  let consecutiveNonStrip = 0;
  for (let x = scanStart; x <= scanLimit; x++) {
    let stripHits = 0;
    for (let i = 0; i < topLines.length; i++) {
      const offU = upperYs[i] * stride + x * 4;
      const bU = cropBgra[offU];
      const gU = cropBgra[offU + 1];
      const rU = cropBgra[offU + 2];
      const lumU = (rU * 3 + gU * 6 + bU) / 10;
      const upperMatch =
        lumU >= 135 && (isParchmentPixel(bU, gU, rU) || isHdrIvoryPixel(bU, gU, rU));

      const offM = midYs[i] * stride + x * 4;
      const bM = cropBgra[offM];
      const gM = cropBgra[offM + 1];
      const rM = cropBgra[offM + 2];
      const lumM = (rM * 3 + gM * 6 + bM) / 10;
      const midMatch =
        lumM >= 135 && (isParchmentPixel(bM, gM, rM) || isHdrIvoryPixel(bM, gM, rM));

      if (upperMatch || midMatch) stripHits++;
    }
    if (stripHits >= Math.max(1, Math.ceil(topLines.length * 0.35))) {
      stripRight = x;
      consecutiveNonStrip = 0;
    } else {
      consecutiveNonStrip++;
      if (consecutiveNonStrip >= 5) break;
    }
  }

  return Math.min(width - 1, Math.round(stripRight + resolvedPitch * 1.03));
}

/**
 * Checks whether an OCR line sits inside a warm parchment or HDR-ivory reward strip (filters
 * out stray HUD labels like "Reserved" / "Life" below the Runeshape Combinations book).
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
      const b = cropBgra[off];
      const g = cropBgra[off + 1];
      const r = cropBgra[off + 2];
      total++;
      if (isParchmentPixel(b, g, r) || isHdrIvoryPixel(b, g, r)) {
        warm++;
      }
    }
  }
  return total > 0 && warm / total >= 0.35;
}

/**
 * Estimates single-line row pitch from OCR line centers, isolating the single-line delta
 * cluster on mixed panels and converting wrapped 2-line pitch when every row wraps.
 */
function estimateRowPitch(lines: readonly OcrLineBox[], height: number): number {
  const heights = lines.map((l) => l.height).sort((a, b) => a - b);
  const medianLineH =
    heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 14;
  const minDelta = Math.max(16, medianLineH * 1.5);
  const maxDelta = Math.max(24, height * 0.16);

  const centers = lines.map((l) => l.y + l.height * 0.5).sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < centers.length; i++) {
    const d = centers[i] - centers[i - 1];
    if (d >= minDelta && d <= maxDelta) {
      deltas.push(d);
    }
  }

  if (deltas.length > 0) {
    deltas.sort((a, b) => a - b);
    const base = deltas[0];
    const singleDeltas = deltas.filter((d) => d <= base * 1.35);
    let pitch = singleDeltas[Math.floor(singleDeltas.length / 2)];
    if (pitch > medianLineH * 3.95) {
      pitch = Math.round(pitch / 1.71);
    }
    return pitch;
  }

  const avgH =
    lines.length > 0
      ? lines.reduce((sum, l) => sum + l.height, 0) / lines.length
      : 14;
  return Math.max(24, Math.round(avgH * 2.55));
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
  // 1. Estimate rowPitch from the single-line OCR center spacing cluster
  const rowPitch = estimateRowPitch(lines, height);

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
      ? leftEdges[Math.floor((leftEdges.length - 1) * 0.25)]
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
  let wrapped = false;
  let rowTop = clampInt(Math.round(centerY - halfRow), 0, height - 1);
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
    const upperCenterY = centerY - rowPitch * 0.8;
    const upperY0 = clampInt(Math.round(upperCenterY - halfTile), 0, height - 1);
    const upperY1 = clampInt(Math.round(upperCenterY + halfTile), upperY0, height - 1);
    const hasSpaceAbove =
      prevLineBottomY === undefined || upperY0 > prevLineBottomY + 2;
    if (hasSpaceAbove && upperY1 < line.y - 2) {
      const wrapMaxX = clampInt(
        Math.min(Math.round(panelRightX - 6), Math.round(stripLeft + rowPitch * 9.0)),
        stripLeft,
        width - 1,
      );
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
      if (gildedIndices.length > 0) {
        wrapped = true;
        rowTop = clampInt(Math.round(upperCenterY - halfRow), 0, height - 1);
      }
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
    wrapped,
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

  // Extract contiguous vertical gold bar peaks (bridging 1px bevel grooves inside double-bevel edges)
  const bars: Array<{ x: number; v: number }> = [];
  let idx = 0;
  while (idx < colCount) {
    if (colGold[idx] >= 0.34) {
      let bestX = xStart + idx;
      let bestV = colGold[idx];
      let j = idx;
      while (
        (j + 1 < colCount && colGold[j + 1] >= 0.28) ||
        (j + 2 < colCount && colGold[j + 2] >= 0.28)
      ) {
        if (j + 1 < colCount && colGold[j + 1] >= 0.28) {
          j++;
        } else {
          j += 2;
        }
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
  // using best-scoring non-overlapping interval selection.
  const minCageW = rowPitch * 0.65;
  const maxCageW = rowPitch * 0.96;
  const idealCageW = rowPitch * 0.76;
  const tileStride = rowPitch * 0.855;
  const firstTileLeft = stripLeft + rowPitch * 0.13;

  const candidates: Array<{
    slot: number;
    leftX: number;
    rightX: number;
    score: number;
    widthErr: number;
  }> = [];

  for (let i = 0; i < bars.length; i++) {
    const left = bars[i];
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
          candidates.push({
            slot,
            leftX: left.x,
            rightX: right.x,
            score: left.v + right.v,
            widthErr: Math.abs(w - idealCageW),
          });
        }
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.widthErr - b.widthErr;
  });

  const chosen: Array<{ leftX: number; rightX: number }> = [];
  const slots = new Set<number>();
  for (const cand of candidates) {
    if (slots.has(cand.slot)) continue;
    const overlaps = chosen.some(
      (u) => !(cand.rightX < u.leftX || cand.leftX > u.rightX),
    );
    if (overlaps) continue;
    chosen.push({ leftX: cand.leftX, rightX: cand.rightX });
    slots.add(cand.slot);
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
