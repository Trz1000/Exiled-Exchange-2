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
  rowTop: number;
  rowBottom: number;
  gildedIndices: number[];
  detectedTileCount: number;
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
 * Checks whether a BGRA pixel matches PoE 2's warm tan/parchment book & row strip palette.
 */
export function isParchmentPixel(b: number, g: number, r: number): boolean {
  if (r < 95 || r > 235) return false;
  if (r < g || g < b) return false;
  const rb = r - b;
  const gb = g - b;
  const rg = r - g;
  if (rb < 16 || rb > 82) return false;
  if (gb < 6 || rg > 48) return false;
  const sat = rb / r;
  return sat >= 0.11 && sat <= 0.48;
}

/**
 * Checks whether a BGRA pixel matches the bright golden succession cage drawn around gilded runes.
 * Uses saturation >= 0.38 and value >= 0.70 to separate the bright gold succession cage
 * from the duller warm tan inner bevel of plain parchment rune plates.
 */
export function isGildedGoldPixel(b: number, g: number, r: number): boolean {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  if (max < 178) return false; // V >= ~0.70
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const delta = max - min;
  if (delta === 0) return false;
  const sat = delta / max;
  if (sat < 0.38) return false;

  // Hue must be in warm gold/yellow range [34 deg, 58 deg], where r is max and g >= b.
  if (r !== max || g < b) return false;
  const hue = (60 * (g - b)) / delta;
  return hue >= 34 && hue <= 58;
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
 * Detects which rune tile slots (0-based left-to-right) on a reward row carry the gilded
 * golden succession cage.
 *
 * Crucially tests the OUTER PERIMETER (top, bottom, left, right borders) of each tile slot
 * rather than tile interior pixels so non-gilded Opulent runes (which have gold glyph ink
 * inside a plain brown plate frame) never false-positive.
 */
export function detectRowGildedTiles(
  cropBgra: Buffer,
  width: number,
  height: number,
  line: OcrLineBox,
  panelRightX: number,
): RowGildedDetection {
  const stride = width * 4;
  const textCenterY = clampInt(
    Math.round(line.y + line.height * 0.5),
    0,
    height - 1,
  );
  const estLineH = Math.max(10, line.height);

  // 1. Find vertical bounds of the enclosing parchment row strip by scanning up/down for
  //    the horizontal dark frame line separating adjacent reward rows.
  const probeXs: number[] = [];
  const probeLeft = clampInt(Math.round(line.x + line.width * 0.15), 2, width - 3);
  const probeRight = clampInt(
    Math.min(panelRightX - 10, line.x + line.width),
    probeLeft + 4,
    width - 2,
  );
  for (let i = 0; i < 6; i++) {
    probeXs.push(
      Math.round(probeLeft + ((probeRight - probeLeft) * i) / 5),
    );
  }

  const isRowSeparatorY = (y: number): boolean => {
    if (y <= 1 || y >= height - 2) return true;
    let dark = 0;
    for (const x of probeXs) {
      const off = y * stride + x * 4;
      const lum =
        (cropBgra[off + 2] * 3 + cropBgra[off + 1] * 6 + cropBgra[off]) / 10;
      if (lum < 128) dark++;
    }
    return dark >= Math.ceil(probeXs.length * 0.65);
  };

  // Scan down from below the text baseline to find bottom border of this row strip.
  const maxDown = Math.max(24, Math.round(estLineH * 2.2));
  let rowBottom = clampInt(Math.round(line.y + estLineH * 1.4), 0, height - 1);
  for (
    let y = clampInt(Math.round(line.y + estLineH + 2), 0, height - 1);
    y <= Math.min(height - 1, textCenterY + maxDown);
    y++
  ) {
    if (isRowSeparatorY(y)) {
      rowBottom = y - 1;
      break;
    }
  }

  // Scan up from above the text to find top border of this row strip.
  // Allow enough upward range to capture wrapped 2-line rows (6-10 rune icons above text).
  const maxUp = Math.max(36, Math.round(estLineH * 5.2));
  let rowTop = clampInt(Math.round(line.y - estLineH * 0.9), 0, height - 1);
  for (
    let y = clampInt(Math.round(line.y - 3), 0, height - 1);
    y >= Math.max(0, line.y - maxUp);
    y--
  ) {
    if (isRowSeparatorY(y)) {
      rowTop = y + 1;
      break;
    }
  }

  // If there is a full tile band above the text, it's a wrapped 2-line row.
  const aboveTextH = Math.max(0, line.y - rowTop);
  const isTwoLine = aboveTextH >= Math.max(20, estLineH * 1.6);

  const tileTop = rowTop;
  const tileBottom = isTwoLine
    ? clampInt(Math.round(line.y - 2), rowTop + 14, rowBottom)
    : rowBottom;
  const tileBandHeight = Math.max(14, tileBottom - tileTop + 1);

  // 2. Locate exact square rune plates directly from their dark vertical border pairs
  //    so tile alignment never drifts across 2-10 runes and never overlaps neighbors.
  const searchRight = isTwoLine
    ? clampInt(panelRightX - 8, 20, width - 1)
    : clampInt(Math.round(line.x - 4), 20, width - 1);

  const plates = findRunePlateBounds(
    cropBgra,
    stride,
    width,
    tileTop,
    tileBottom,
    tileBandHeight,
    searchRight,
  );
  if (plates.length === 0) {
    return {
      rowTop,
      rowBottom,
      gildedIndices: [],
      detectedTileCount: 0,
    };
  }

  // 3. For each detected rune plate [x0..x1], sample strictly OUTSIDE its dark plate frame
  //    (where the bright golden succession cage & crown tabs live). Because we stay outside
  //    [x0..x1], inner tan bevels and Opulent's interior gold glyph ink produce ~0.00.
  const gildedIndices: number[] = [];
  for (let slot = 0; slot < plates.length; slot++) {
    const { x0, x1 } = plates[slot];
    const plateW = x1 - x0 + 1;
    const cageW = Math.max(2, Math.round(plateW * 0.1));
    const innerTop = tileTop + 2;
    const innerBot = Math.max(innerTop, tileBottom - 2);

    const leftOutX0 = Math.max(0, x0 - cageW - 1);
    const leftOutX1 = Math.max(0, x0 - 1);
    const rightOutX0 = Math.min(width - 1, x1 + 1);
    const rightOutX1 = Math.min(width - 1, x1 + cageW + 1);

    const leftOut = goldFraction(
      cropBgra,
      stride,
      leftOutX0,
      leftOutX1,
      innerTop,
      innerBot,
    );
    const rightOut = goldFraction(
      cropBgra,
      stride,
      rightOutX0,
      rightOutX1,
      innerTop,
      innerBot,
    );

    const topOutY0 = Math.max(0, tileTop - 1);
    const topOutY1 = Math.min(height - 1, tileTop + cageW);
    const botOutY0 = Math.max(0, tileBottom - cageW);
    const botOutY1 = Math.min(height - 1, tileBottom + 1);
    const topOut = goldFraction(cropBgra, stride, x0, x1, topOutY0, topOutY1);
    const botOut = goldFraction(cropBgra, stride, x0, x1, botOutY0, botOutY1);

    // A real gilded cage wraps both left AND right outside the dark plate frame
    // plus top/bottom crown borders. Non-gilded plates (including Opulent) score ~0.00.
    if (
      leftOut >= 0.1 &&
      rightOut >= 0.1 &&
      (topOut >= 0.04 || botOut >= 0.08 || leftOut + rightOut >= 0.35)
    ) {
      gildedIndices.push(slot);
    }
  }

  return {
    rowTop,
    rowBottom,
    gildedIndices,
    detectedTileCount: plates.length,
  };
}

function findRunePlateBounds(
  bgra: Buffer,
  stride: number,
  width: number,
  tileTop: number,
  tileBottom: number,
  tileBandHeight: number,
  searchRight: number,
): Array<{ x0: number; x1: number }> {
  // Sample the middle 75% vertically so horizontal row borders don't trigger vertical checks.
  const yPad = Math.max(2, Math.round(tileBandHeight * 0.14));
  const y0 = tileTop + yPad;
  const y1 = Math.max(y0, tileBottom - yPad);
  const sampleCount = y1 - y0 + 1;
  if (sampleCount < 6) return [];

  // Walk past the left book border into the parchment strip first.
  let startX = -1;
  const maxStartX = Math.min(searchRight, Math.round(width * 0.35));
  for (let x = 4; x < maxStartX; x++) {
    let warm = 0;
    for (let y = y0; y <= y1; y += 2) {
      const off = y * stride + x * 4;
      if (isParchmentPixel(bgra[off], bgra[off + 1], bgra[off + 2])) warm++;
    }
    if (warm >= Math.ceil((sampleCount / 2) * 0.45)) {
      startX = x;
      break;
    }
  }
  if (startX < 0) return [];

  // Find every strong dark vertical border column (dark brown square plate left/right edges).
  const isBorderCol = (x: number): boolean => {
    let dark = 0;
    for (let y = y0; y <= y1; y++) {
      const off = y * stride + x * 4;
      const lum = (bgra[off + 2] * 3 + bgra[off + 1] * 6 + bgra[off]) / 10;
      if (lum < 125) dark++;
    }
    return dark / sampleCount >= 0.7;
  };

  const borderXs: number[] = [];
  let x = startX;
  while (x < searchRight) {
    if (isBorderCol(x)) {
      // Collapse contiguous 1-3px thick border into its center x
      let end = x;
      while (end + 1 < searchRight && isBorderCol(end + 1)) end++;
      if (end - x <= 4) {
        borderXs.push(Math.round((x + end) / 2));
      }
      x = end + 1;
    } else {
      x++;
    }
  }

  // Pair consecutive border columns separated by a valid square plate width (~0.68..1.08 * tileBandHeight).
  const minPlateW = Math.max(12, Math.round(tileBandHeight * 0.68));
  const maxPlateW = Math.round(tileBandHeight * 1.08);
  const plates: Array<{ x0: number; x1: number }> = [];

  let i = 0;
  while (i < borderXs.length && plates.length < 10) {
    const leftX = borderXs[i];
    let paired = false;
    for (let j = i + 1; j < borderXs.length; j++) {
      const span = borderXs[j] - leftX;
      if (span < minPlateW) continue;
      if (span > maxPlateW) break;
      if (tileSlotHasContent(bgra, stride, leftX, borderXs[j], tileTop, tileBottom)) {
        plates.push({ x0: leftX, x1: borderXs[j] });
        i = j + 1;
        paired = true;
        break;
      }
    }
    if (!paired) i++;
  }

  return plates;
}

function tileSlotHasContent(
  bgra: Buffer,
  stride: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): boolean {
  const padX = Math.max(2, Math.floor((x1 - x0) * 0.18));
  const padY = Math.max(2, Math.floor((y1 - y0) * 0.18));
  let total = 0;
  let nonParchment = 0;

  for (let y = y0 + padY; y <= y1 - padY; y += 2) {
    const rowOff = y * stride;
    for (let x = x0 + padX; x <= x1 - padX; x += 2) {
      total++;
      const off = rowOff + x * 4;
      const b = bgra[off];
      const g = bgra[off + 1];
      const r = bgra[off + 2];
      const lum = (r * 3 + g * 6 + b) / 10;
      if (lum < 118 || isGildedGoldPixel(b, g, r) || (!isParchmentPixel(b, g, r) && lum < 170)) {
        nonParchment++;
      }
    }
  }

  return total > 0 && nonParchment / total >= 0.08;
}

function goldFraction(
  bgra: Buffer,
  stride: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number {
  let hits = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * stride;
    for (let x = x0; x <= x1; x++) {
      total++;
      const off = rowOff + x * 4;
      if (isGildedGoldPixel(bgra[off], bgra[off + 1], bgra[off + 2])) {
        hits++;
      }
    }
  }
  return total > 0 ? hits / total : 0;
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
