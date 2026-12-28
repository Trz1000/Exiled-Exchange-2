import * as fs from "node:fs";
import * as path from "node:path";
import type { StashSnapshotItem, StashSnapshotProgress } from "../../../ipc/types";
import type { StashCellCoord } from "./stash-grid-detector";

export interface ItemFootprintBounds {
  minW: number;
  minH: number;
  maxW: number;
  maxH: number;
}

export interface ItemFootprintIndex {
  language: string;
  baseByName: Map<string, ItemFootprintBounds>;
  uniqueByName: Map<string, ItemFootprintBounds>;
  gemNames: Set<string>;
  multicellBasesDesc: Array<{ name: string; bounds: ItemFootprintBounds }>;
}

export type ProbeCellOutcome =
  | { status: "cancelled" }
  | { status: "empty" }
  | { status: "copy-failed" }
  | { status: "item"; text: string };

export interface ScanOccupiedStashCellsOptions {
  occupied: readonly StashCellCoord[];
  gridSize: 12 | 24;
  probeCell: (col: number, row: number) => Promise<ProbeCellOutcome>;
  footprintIndex?: ItemFootprintIndex | null;
  onProgress?: (progress: StashSnapshotProgress) => void;
  isCancelled?: () => boolean;
  maxConsecutiveEmptyCopies?: number;
}

export interface ScanOccupiedStashCellsResult {
  items: StashSnapshotItem[];
  cancelled: boolean;
  abortReason?: string;
  scanned: number;
}

export const ITEM_CLASS_PREFIXES = [
  "Item Class: ",
  "Класс предмета: ",
  "Classe d'objet: ",
  "Gegenstandsklasse: ",
  "Classe do Item: ",
  "Clase de objeto: ",
  "ชนิดไอเทม: ",
  "아이템 종류: ",
  "物品種類: ",
  "物品类别: ",
  "アイテムクラス: ",
];

export const RARITY_PREFIXES = [
  "Rarity: ",
  "Редкость: ",
  "Rareté: ",
  "Seltenheit: ",
  "Raridade: ",
  "Rareza: ",
  "아이템 희귀도: ",
  "稀有度: ",
  "レアリティ: ",
];

export const ITEM_PREFIXES = [...ITEM_CLASS_PREFIXES, ...RARITY_PREFIXES];

const CANNOT_USE_ITEM_LINES = new Set<string>([
  "You cannot use this item. Its stats will be ignored",
  "你無法使用這項裝備，它的數值將被忽略",
  "Du kannst diesen Gegenstand nicht benutzen. Seine Eigenschaften werden ignoriert.",
  "No puedes usar este objeto. Sus estadísticas serán ignoradas",
  "Vous ne pouvez pas utiliser cet objet ; ses stats sont ignorées.",
  "このアイテムを使用できません。アイテムの効果は無視されます",
  "아이템 착용 불가. 아이템 효과 미적용",
  "Você não pode usar este item. Os efeitos serão ignorados.",
  "Вы не можете использовать этот предмет, его параметры не будут учтены",
  "คุณไม่สามารถใช้ไอเทมชิ้นนี้ได้ Stats ของไอเทมนี้จะไม่มีผล",
]);

const LEADING_PREFIX_RE =
  /^(?:Superior|Exceptional|Runeforged|Runemastered|Synthesised|Blighted|Blight-ravaged)\s+/i;

const MARKUP_RE = /<<[^>]*>>/g;

/**
 * Fallback footprint bounds keyed by English `Item Class:` line when an item
 * cannot be matched directly in `items.ndjson`. Covers PoE 2's split shield
 * classes (`Tower Shields`, `Targes`, `Crest Shields`, `Bucklers`) as well as
 * all standard multi-cell equipment classes.
 */
const ITEM_CLASS_FOOTPRINTS: Record<string, ItemFootprintBounds> = {
  "Body Armours": fixed(2, 3),
  Helmets: fixed(2, 2),
  Gloves: fixed(2, 2),
  Boots: fixed(2, 2),
  Bucklers: fixed(2, 2),
  "Tower Shields": fixed(2, 4),
  Targes: fixed(2, 3),
  "Crest Shields": fixed(2, 3),
  Shields: { minW: 2, minH: 3, maxW: 2, maxH: 4 },
  Foci: fixed(2, 3),
  Quivers: fixed(2, 3),
  Belts: fixed(2, 1),
  "Two Hand Swords": fixed(2, 4),
  "Two Hand Axes": fixed(2, 4),
  "Two Hand Maces": fixed(2, 4),
  Bows: fixed(2, 4),
  Crossbows: fixed(2, 4),
  Warstaves: fixed(2, 4),
  Quarterstaves: fixed(2, 4),
  Staves: fixed(1, 4),
  Spears: fixed(1, 4),
  "One Hand Swords": fixed(2, 3),
  "One Hand Axes": fixed(2, 3),
  "One Hand Maces": fixed(2, 3),
  Flails: fixed(2, 3),
  Sceptres: fixed(2, 3),
  Daggers: fixed(1, 3),
  "Rune Daggers": fixed(1, 3),
  Claws: fixed(2, 2),
  Wands: { minW: 1, minH: 3, maxW: 2, maxH: 3 },
  Talismans: fixed(2, 2),
  Traps: fixed(2, 2),
  "Trap Tools": fixed(2, 2),
  "Life Flasks": fixed(1, 2),
  "Mana Flasks": fixed(1, 2),
  "Hybrid Flasks": fixed(1, 2),
  "Utility Flasks": fixed(1, 2),
  Relics: { minW: 1, minH: 1, maxW: 4, maxH: 4 },
};

const indexCache = new Map<string, ItemFootprintIndex>();

interface RawNdjsonItem {
  name?: unknown;
  refName?: unknown;
  namespace?: unknown;
  w?: unknown;
  h?: unknown;
}

/**
 * Loads and caches item grid footprints from `items.ndjson` (always loading `en`
 * plus the requested locale when non-English). Returns `null` if no data file
 * can be found on disk.
 */
export function loadItemFootprintIndex(
  language = "en",
): ItemFootprintIndex | null {
  const lang = language.trim() || "en";
  const cached = indexCache.get(lang);
  if (cached) return cached;

  const languagesToLoad = lang === "en" ? ["en"] : ["en", lang];
  const baseByName = new Map<string, ItemFootprintBounds>();
  const uniqueByName = new Map<string, ItemFootprintBounds>();
  const gemNames = new Set<string>();
  let loadedAny = false;

  for (const l of languagesToLoad) {
    const filePath = findItemsNdjsonPath(l);
    if (!filePath) continue;
    loadedAny = true;

    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }

    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      let entry: RawNdjsonItem;
      try {
        entry = JSON.parse(line) as RawNdjsonItem;
      } catch {
        continue;
      }

      const ns = typeof entry.namespace === "string" ? entry.namespace : "";
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const refName =
        typeof entry.refName === "string" ? entry.refName.trim() : "";

      if (ns === "GEM") {
        if (name) gemNames.add(name);
        if (refName) gemNames.add(refName);
        continue;
      }

      if (name === "INCOMPLETE" || refName === "INCOMPLETE") {
        continue;
      }

      const w = clampPositiveInt(entry.w);
      const h = clampPositiveInt(entry.h);

      if (ns === "ITEM") {
        if (name) mergeBounds(baseByName, name, w, h);
        if (refName) mergeBounds(baseByName, refName, w, h);
      } else if (ns === "UNIQUE") {
        if (name) mergeBounds(uniqueByName, name, w, h);
        if (refName) mergeBounds(uniqueByName, refName, w, h);
      }
    }
  }

  if (!loadedAny) return null;

  const multicellBasesDesc: Array<{
    name: string;
    bounds: ItemFootprintBounds;
  }> = [];
  for (const [name, bounds] of baseByName) {
    if (name.length >= 3 && (bounds.maxW > 1 || bounds.maxH > 1)) {
      multicellBasesDesc.push({ name, bounds });
    }
  }
  multicellBasesDesc.sort((a, b) => b.name.length - a.name.length);

  const index: ItemFootprintIndex = {
    language: lang,
    baseByName,
    uniqueByName,
    gemNames,
    multicellBasesDesc,
  };
  indexCache.set(lang, index);
  return index;
}

/**
 * Resolves the grid footprint bounds (`minW..maxW × minH..maxH`) of a copied PoE 2
 * item using `items.ndjson` first and `ITEM_CLASS_FOOTPRINTS` as fallback.
 */
export function resolveClipboardItemFootprint(
  text: string,
  index?: ItemFootprintIndex | null,
): ItemFootprintBounds | null {
  const { itemClass, nameplate } = parseClipboardHeader(text);

  if (index && nameplate.length > 0) {
    if (nameplate.length >= 2) {
      const name = cleanName(nameplate[0]);
      const baseType = cleanName(nameplate[1]);

      const baseBounds = lookupWithPrefixStrip(index.baseByName, baseType);
      if (baseBounds) return baseBounds;

      const uniqueBounds = lookupWithPrefixStrip(index.uniqueByName, name);
      if (uniqueBounds) return uniqueBounds;
    } else {
      const single = cleanName(nameplate[0]);
      if (single) {
        const baseBounds = lookupWithPrefixStrip(index.baseByName, single);
        if (index.gemNames.has(single) && !baseBounds) {
          return fixed(1, 1);
        }
        if (baseBounds) return baseBounds;

        const uniqueBounds = lookupWithPrefixStrip(index.uniqueByName, single);
        if (uniqueBounds) return uniqueBounds;

        const stripped = stripLeadingPrefixes(single);
        for (const candidate of index.multicellBasesDesc) {
          if (
            containsWordBounded(single, candidate.name) ||
            (stripped !== single &&
              containsWordBounded(stripped, candidate.name))
          ) {
            return candidate.bounds;
          }
        }
      }
    }
  }

  if (itemClass && itemClass in ITEM_CLASS_FOOTPRINTS) {
    return ITEM_CLASS_FOOTPRINTS[itemClass];
  }

  return null;
}

interface SeenMultiCellEntry {
  col: number;
  row: number;
  minW: number;
  minH: number;
  maxW: number;
  maxH: number;
}

/**
 * Traverses occupied stash cells, probes unvisited slots, anchors multi-cell
 * origins to their true top-left corner, claims guaranteed `minW × minH` cells,
 * and deduplicates variable-size items without overwriting multiple identical
 * items in the same row.
 */
export async function scanOccupiedStashCells(
  options: ScanOccupiedStashCellsOptions,
): Promise<ScanOccupiedStashCellsResult> {
  const {
    occupied,
    gridSize,
    probeCell,
    footprintIndex,
    onProgress,
    isCancelled,
    maxConsecutiveEmptyCopies = 2,
  } = options;

  const items: StashSnapshotItem[] = [];
  const visited = new Set<string>();
  const claimedCells = new Set<string>();
  const confirmedEmpty = new Set<string>();
  const seenMultiCell = new Map<string, SeenMultiCellEntry[]>();

  let consecutiveEmptyCopies = 0;
  let scanned = 0;
  let cancelled = false;
  let abortReason: string | undefined;

  const claimRect = (c0: number, r0: number, c1: number, r1: number) => {
    const startCol = Math.max(0, c0);
    const startRow = Math.max(0, r0);
    const endCol = Math.min(gridSize - 1, c1);
    const endRow = Math.min(gridSize - 1, r1);
    for (let dy = startRow; dy <= endRow; dy++) {
      for (let dx = startCol; dx <= endCol; dx++) {
        const k = `${dx},${dy}`;
        visited.add(k);
        claimedCells.add(k);
      }
    }
  };

  for (const cell of occupied) {
    if (isCancelled?.()) {
      cancelled = true;
      break;
    }

    const key = `${cell.col},${cell.row}`;
    if (visited.has(key) || claimedCells.has(key)) {
      scanned++;
      continue;
    }

    const res = await probeCell(cell.col, cell.row);
    if (res.status === "cancelled") {
      cancelled = true;
      break;
    }

    visited.add(key);
    scanned++;

    if (res.status === "empty") {
      confirmedEmpty.add(key);
      onProgress?.({
        phase: "scanning",
        scanned,
        total: occupied.length,
        found: items.length,
      });
      continue;
    }

    if (res.status === "copy-failed") {
      consecutiveEmptyCopies++;
      if (consecutiveEmptyCopies >= maxConsecutiveEmptyCopies) {
        cancelled = true;
        abortReason =
          "Snapshot aborted: Ctrl+C did not copy hovered item text (check PoE 2 focus/keybinds)";
        break;
      }
      onProgress?.({
        phase: "scanning",
        scanned,
        total: occupied.length,
        found: items.length,
      });
      continue;
    }

    consecutiveEmptyCopies = 0;
    const text = res.text;
    const bounds = resolveClipboardItemFootprint(text, footprintIndex);
    const minW = bounds?.minW ?? 1;
    const minH = bounds?.minH ?? 1;
    const maxW = bounds?.maxW ?? minW;
    const maxH = bounds?.maxH ?? minH;
    const isVariable = maxW > minW || maxH > minH;

    // Anchor true top-left corner for multi-cell items in case a dim corner cell
    // (e.g. diagonal bow top-left) was not visited first.
    let topCol = cell.col;
    let topRow = cell.row;
    if (maxW > 1 || maxH > 1) {
      while (topCol > 0 && cell.col - topCol < maxW - 1) {
        const leftKey = `${topCol - 1},${topRow}`;
        if (claimedCells.has(leftKey) || confirmedEmpty.has(leftKey)) {
          break;
        }
        const leftRes = await probeCell(topCol - 1, topRow);
        if (leftRes.status === "cancelled") {
          cancelled = true;
          break;
        }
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

      while (!cancelled && topRow > 0 && cell.row - topRow < maxH - 1) {
        const upKey = `${topCol},${topRow - 1}`;
        if (claimedCells.has(upKey) || confirmedEmpty.has(upKey)) {
          break;
        }
        const upRes = await probeCell(topCol, topRow - 1);
        if (upRes.status === "cancelled") {
          cancelled = true;
          break;
        }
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

      if (cancelled) break;
    }

    let isDuplicate = claimedCells.has(`${topCol},${topRow}`);
    if (!isDuplicate && isVariable) {
      const prevList = seenMultiCell.get(text) ?? [];
      const matched = prevList.find(
        (prev) =>
          topCol >= prev.col &&
          topCol < prev.col + prev.maxW &&
          topRow >= prev.row &&
          topRow < prev.row + prev.maxH,
      );
      if (matched) {
        isDuplicate = true;
        // Claim full width/height along confirmed extra rows/cols of this item.
        claimRect(
          matched.col,
          matched.row,
          Math.max(matched.col + matched.minW - 1, topCol, cell.col),
          Math.max(matched.row + matched.minH - 1, topRow, cell.row),
        );
      } else {
        prevList.push({ col: topCol, row: topRow, minW, minH, maxW, maxH });
        seenMultiCell.set(text, prevList);
      }
    }

    claimedCells.add(key);
    if (!isDuplicate) {
      items.push({
        col: topCol,
        row: topRow,
        clipboard: text,
      });
      if (minW > 1 || minH > 1) {
        claimRect(topCol, topRow, topCol + minW - 1, topRow + minH - 1);
      }
    }

    onProgress?.({
      phase: "scanning",
      scanned,
      total: occupied.length,
      found: items.length,
    });
  }

  return { items, cancelled, abortReason, scanned };
}

function parseClipboardHeader(text: string): {
  itemClass: string | null;
  nameplate: string[];
} {
  const cleaned = text.replaceAll("\u200b", "");
  const lines = cleaned.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const sections: string[][] = [[]];
  for (const line of lines) {
    if (line === "--------") {
      sections.push([]);
    } else {
      sections[sections.length - 1].push(line);
    }
  }
  const nonEmpty = sections.filter((s) => s.length > 0);
  if (nonEmpty.length === 0) {
    return { itemClass: null, nameplate: [] };
  }

  const headerLines = [...nonEmpty[0]];
  let itemClass: string | null = null;
  if (headerLines.length > 0) {
    const first = headerLines[0];
    const matchedPrefix = ITEM_CLASS_PREFIXES.find((p) => first.startsWith(p));
    if (matchedPrefix) {
      itemClass = first.slice(matchedPrefix.length).trim();
      headerLines.shift();
    }
  }

  if (
    headerLines.length > 0 &&
    RARITY_PREFIXES.some((p) => headerLines[0].startsWith(p))
  ) {
    headerLines.shift();
  }

  // Red unequipable items place a warning line in section 0 and move the nameplate to section 1.
  if (
    headerLines.length === 1 &&
    nonEmpty.length > 1 &&
    CANNOT_USE_ITEM_LINES.has(headerLines[0].trim())
  ) {
    return { itemClass, nameplate: nonEmpty[1] };
  }

  return { itemClass, nameplate: headerLines };
}

function cleanName(raw: string): string {
  return raw.replace(MARKUP_RE, "").trim();
}

function stripLeadingPrefixes(name: string): string {
  let out = name;
  while (true) {
    const next = out.replace(LEADING_PREFIX_RE, "");
    if (next === out) break;
    out = next;
  }
  return out.trim();
}

function lookupWithPrefixStrip(
  map: Map<string, ItemFootprintBounds>,
  name: string,
): ItemFootprintBounds | null {
  if (!name) return null;
  const direct = map.get(name);
  if (direct) return direct;

  const stripped = stripLeadingPrefixes(name);
  if (stripped && stripped !== name) {
    return map.get(stripped) ?? null;
  }
  return null;
}

function containsWordBounded(haystack: string, needle: string): boolean {
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    const beforeOk = idx === 0 || !isWordChar(haystack[idx - 1]);
    const end = idx + needle.length;
    const afterOk = end === haystack.length || !isWordChar(haystack[end]);
    if (beforeOk && afterOk) return true;
    idx = haystack.indexOf(needle, idx + 1);
  }
  return false;
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch);
}

function mergeBounds(
  map: Map<string, ItemFootprintBounds>,
  key: string,
  w: number,
  h: number,
): void {
  const prev = map.get(key);
  if (!prev) {
    map.set(key, fixed(w, h));
    return;
  }
  prev.minW = Math.min(prev.minW, w);
  prev.minH = Math.min(prev.minH, h);
  prev.maxW = Math.max(prev.maxW, w);
  prev.maxH = Math.max(prev.maxH, h);
}

function fixed(w: number, h: number): ItemFootprintBounds {
  return { minW: w, minH: h, maxW: w, maxH: h };
}

function clampPositiveInt(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1) return 1;
  return Math.floor(v);
}

function findItemsNdjsonPath(language: string): string | null {
  const candidates: string[] = [];
  if (typeof __dirname === "string") {
    candidates.push(path.join(__dirname, "data", language, "items.ndjson"));
    candidates.push(
      path.resolve(
        __dirname,
        "../../..",
        "renderer/public/data",
        language,
        "items.ndjson",
      ),
    );
  }
  candidates.push(
    path.resolve(process.cwd(), "public/data", language, "items.ndjson"),
  );
  candidates.push(
    path.resolve(
      process.cwd(),
      "renderer/public/data",
      language,
      "items.ndjson",
    ),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
