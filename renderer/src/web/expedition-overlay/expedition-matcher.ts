import { distance as levenshtein } from "fastest-levenshtein";
import type { ExpeditionOcrRow } from "@ipc/types";
import {
  smartCurrencyValue,
  type CurrencyValue,
  type ExchangeRates,
  type PriceIndexEntry,
} from "@/web/background/Prices";
import {
  normalizeLookupName,
  stripLevelSuffix,
  type ExpeditionDatasetIndex,
  type IndexedRecipe,
  type RuneshapeMeta,
} from "./expedition-data";

export interface ParsedRewardLine {
  rawText: string;
  qty: number;
  hasExplicitQty: boolean;
  name: string;
  level: number | null;
  isUnmarketableSkill: boolean;
}

export interface MatchedExpeditionRow {
  id: string;
  rawText: string;
  displayName: string;
  qty: number;
  /** Vertical anchor (0..1) relative to game height — locked to the OCR reward text row */
  centerY: number;
  rowTop: number;
  rowHeight: number;
  /** Total row value in Divines (unitPrice * qty), or null when unpriced */
  totalDiv: number | null;
  price: CurrencyValue | null;
  unitPrice: CurrencyValue | null;
  formattedAmount: string;
  isBest: boolean;
  /** Highlighted when this row carries a top-tier propagation rune (Opulent/Power/Bond/Time) */
  isRecommendedRune: boolean;
  priceTier: "div" | "high-chaos" | "chaos" | "exalted" | "unpriced";
  gildedRunes: RuneshapeMeta[];
  matchedRecipeName: string | null;
  recipeRuneCount: number;
}

export type RemnantVerdict =
  | "reroll"
  | "take-rune"
  | "keep-reward"
  | "take-reward-or-rune"
  | "caution-high-slot";

export interface RemnantAdvice {
  verdict: RemnantVerdict;
  headline: string;
  reason: string;
  topRune: RuneshapeMeta | null;
  bestPrice: CurrencyValue | null;
  bestFormatted: string | null;
  rerollCost: CurrencyValue | null;
  rerollCostFormatted: string | null;
  thresholdChaos: number;
  maxSlots: number;
}

const GENERIC_UNPRICED_PATTERNS: RegExp[] = [
  /^unique\s+(jewellery|ring|belt|amulet|helmet|gloves|boots|body armour|shield|quiver|focus|staff|wand|bow|crossbow|one hand mace|two hand mace|quarterstaff|spear|sceptre|sword|talisman|flail|claw|dagger|axe|charm|flask|jewel)$/i,
  /^(very\s+)?rare\s+unique\s+item$/i,
  /^random\s+currency$/i,
  /^verisium\s+pile$/i,
];

/** Priority order for top carry-over propagation runes (PoE 2 Expedition meta). */
const GREAT_RUNE_PRIORITY: Record<string, number> = {
  Opulent: 0,
  Power: 1,
  Bond: 2,
  Time: 3,
};

function decodeOcrQtyToken(raw: string): number | null {
  const digits = raw
    .replace(/[Il|!]/g, "1")
    .replace(/O/g, "0")
    .replace(/[Zz]/g, "2")
    .replace(/[Ss]/g, "5");
  if (!/^\d{1,3}$/.test(digits)) return null;
  const parsed = Number.parseInt(digits, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 999) return null;
  return parsed;
}

/**
 * Parses an OCR'd reward text line from PoE 2's Runeshape Combinations panel.
 * Handles Fontin serif OCR confusions on leading quantities (e.g. "IX ", "lx ", "l0x ", "3xDivine").
 */
export function parseRewardLine(rawText: string): ParsedRewardLine | null {
  let text = rawText.trim().replace(/\s+/g, " ");
  if (text.length < 3) return null;

  // Handle "Skill Level 20: Rain of Blades" / "Support Level 20: ..."
  const skillMatch = text.match(
    /^(?:skill|support|spirit)\s+level\s*(\d+)\s*[:-]\s*(.+)$/i,
  );
  if (skillMatch) {
    return {
      rawText,
      qty: 1,
      hasExplicitQty: false,
      name: skillMatch[2].trim(),
      level: Number(skillMatch[1]),
      isUnmarketableSkill: true,
    };
  }

  // Parse leading quantity token: "6x Armourer's Scrap", "IX Ancient Rune of Decay",
  // "l0x Chaos Orb", "3xDivine Orb" (missing space before uppercase letter), "10× ..."
  let qty = 1;
  let hasExplicitQty = false;
  const leadQtySpaced = text.match(/^([0-9Il|!OoZzSs]{1,3})\s*[xX×]\s+(.+)$/);
  const leadQtyTight = !leadQtySpaced
    ? text.match(/^([0-9Il|!]{1,3})[xX×]([A-Z].+)$/)
    : null;
  const leadMatch = leadQtySpaced ?? leadQtyTight;

  if (leadMatch) {
    const parsedQty = decodeOcrQtyToken(leadMatch[1]);
    if (parsedQty !== null) {
      qty = parsedQty;
      hasExplicitQty = true;
      text = leadMatch[2].trim();
    } else if (leadQtySpaced) {
      // Drop unrecognized OCR stack-prefix artifacts (e.g. "1ox Chaos Orb") without applying 10x
      text = leadMatch[2].trim();
    }
  } else {
    // Also support trailing " x3" form
    const trailQty = text.match(/^(.+?)\s+[xX×]([0-9]{1,3})$/);
    if (trailQty) {
      const parsedQty = decodeOcrQtyToken(trailQty[2]);
      if (parsedQty !== null) {
        qty = parsedQty;
        hasExplicitQty = true;
        text = trailQty[1].trim();
      }
    }
  }

  // Normalize "Level 20 Uncut Skill Gem" -> "Uncut Skill Gem (Level 20)"
  const leadLevel = text.match(/^level\s*(\d+)\s+(.+)$/i);
  if (leadLevel) {
    text = `${leadLevel[2].trim()} (Level ${leadLevel[1]})`;
  }

  const { baseName, level } = stripLevelSuffix(text);
  if (baseName.length < 3) return null;

  return {
    rawText,
    qty,
    hasExplicitQty,
    name: level != null ? `${baseName} (Level ${level})` : baseName,
    level,
    isUnmarketableSkill: false,
  };
}

export function isGenericUnpricedReward(name: string): boolean {
  const { baseName } = stripLevelSuffix(name);
  return GENERIC_UNPRICED_PATTERNS.some((re) => re.test(baseName));
}

export function formatCompactAmount(price: CurrencyValue): string {
  const val = price.min;
  if (price.currency === "exalted" && val < 1) {
    return "<1";
  }
  if (val >= 100) {
    return Math.round(val).toLocaleString("en-US");
  }
  if (val >= 10) {
    return Math.round(val).toString();
  }
  const rounded = Number(val.toFixed(1));
  return rounded.toString();
}

/**
 * Resolves the effective reward stack quantity by cross-checking OCR'd quantities against
 * the known PoE2DB recipe stack sizes for the matched reward (preventing OCR prefix misreads
 * like "1Ox Masterwork Rune" from multiplying single-item rewards by 10x).
 */
export function resolveEffectiveQty(
  parsed: ParsedRewardLine,
  recipeMatch: IndexedRecipe | null,
  dataset: ExpeditionDatasetIndex | null,
): number {
  if (!recipeMatch || !dataset) {
    return parsed.qty;
  }

  const byBase = dataset.byNormBaseName.get(recipeMatch.normBaseName) ?? [];
  const byName = dataset.byNormName.get(recipeMatch.normName) ?? [];
  const sourceList = byBase.length > 0 ? byBase : byName;
  const validQtys = Array.from(new Set(sourceList.map((r) => r.recipe.qty)));

  // If OCR omitted the leading stack multiplier on a recipe that only exists with qty > 1
  // (e.g. "Perfect Chaos Orb" where the sole recipe grants 3x), apply the recipe's qty.
  if (!parsed.hasExplicitQty) {
    if (byName.length === 1 && recipeMatch.recipe.qty > 1) {
      return recipeMatch.recipe.qty;
    }
    return 1;
  }

  if (validQtys.length === 0 || validQtys.includes(parsed.qty)) {
    return parsed.qty;
  }

  if (validQtys.length === 1) {
    return validQtys[0];
  }

  // Prefer the ones digit first (handles leading stray glyph like "13x" -> 3), then tens digit
  // (handles trailing stray "0" like "10x" -> 1).
  const stripped = [parsed.qty % 10, Math.floor(parsed.qty / 10)].filter(
    (c) => c > 0,
  );
  for (const cand of stripped) {
    if (validQtys.includes(cand)) {
      return cand;
    }
  }

  let closest = validQtys[0];
  let bestDiff = Math.abs(closest - parsed.qty);
  for (let i = 1; i < validQtys.length; i++) {
    const diff = Math.abs(validQtys[i] - parsed.qty);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = validQtys[i];
    }
  }
  return closest;
}

export function matchExpeditionRows(
  ocrRows: readonly ExpeditionOcrRow[],
  priceIndex: readonly PriceIndexEntry[],
  dataset: ExpeditionDatasetIndex | null,
  rates: ExchangeRates,
): MatchedExpeditionRow[] {
  const priceByNorm = buildPriceLookup(priceIndex);
  const results: MatchedExpeditionRow[] = [];

  for (let i = 0; i < ocrRows.length; i++) {
    const row = ocrRows[i];
    const parsed = parseRewardLine(row.text);
    if (!parsed) continue;

    const recipeMatch = dataset
      ? findBestRecipe(parsed, row.detectedTileCount, dataset)
      : null;

    const effectiveQty = resolveEffectiveQty(parsed, recipeMatch, dataset);

    const canonicalName = recipeMatch ? recipeMatch.recipe.name : parsed.name;
    const isUnpriced =
      parsed.isUnmarketableSkill || isGenericUnpricedReward(canonicalName);

    let priceEntry: PriceIndexEntry | null = null;
    if (!isUnpriced) {
      priceEntry = findBestPrice(canonicalName, parsed.name, priceByNorm, priceIndex);
    }

    // Discard pure OCR garbage that matched neither a known recipe nor a known market item
    // nor a generic reward category.
    if (!recipeMatch && !priceEntry && !isUnpriced) {
      continue;
    }

    let totalDiv: number | null = null;
    let price: CurrencyValue | null = null;
    let unitPrice: CurrencyValue | null = null;
    let formattedAmount = "—";
    let priceTier: MatchedExpeditionRow["priceTier"] = "unpriced";

    if (priceEntry && priceEntry.primaryValue > 0) {
      totalDiv = priceEntry.primaryValue * effectiveQty;
      price = smartCurrencyValue(totalDiv, rates);
      unitPrice = smartCurrencyValue(priceEntry.primaryValue, rates);
      formattedAmount = formatCompactAmount(price);
      if (price.currency === "div") {
        priceTier = "div";
      } else if (price.currency === "chaos") {
        priceTier = price.min >= 10 ? "high-chaos" : "chaos";
      } else {
        priceTier = "exalted";
      }
    }

    const gildedRunes = resolveGildedRunes(
      row.gildedIndices,
      row.detectedTileCount,
      recipeMatch,
      dataset,
    );

    const hasGreatRune = gildedRunes.some((r) => r.rating === "great");

    // Prefer exact OCR-line centerY so cards never drift when row dividers are bright
    const centerY =
      typeof row.centerY === "number" && row.centerY > 0
        ? row.centerY
        : row.y + row.height * 0.45;

    results.push({
      id: `${i}:${canonicalName}:${effectiveQty}`,
      rawText: row.text,
      displayName: priceEntry ? priceEntry.name : canonicalName,
      qty: effectiveQty,
      centerY,
      rowTop: row.rowTop,
      rowHeight: row.rowHeight,
      totalDiv,
      price,
      unitPrice,
      formattedAmount,
      isBest: false,
      isRecommendedRune: hasGreatRune,
      priceTier,
      gildedRunes,
      matchedRecipeName: recipeMatch ? recipeMatch.recipe.name : null,
      recipeRuneCount: recipeMatch ? recipeMatch.recipe.runes.length : 0,
    });
  }

  // Highlight the highest-value priced row when at least 2 rows have market prices
  const pricedRows = results.filter((r) => r.totalDiv != null && r.totalDiv > 0);
  if (pricedRows.length >= 2) {
    let bestVal = -1;
    for (const r of pricedRows) {
      if (r.totalDiv! > bestVal) bestVal = r.totalDiv!;
    }
    for (const r of pricedRows) {
      if (r.totalDiv === bestVal) {
        r.isBest = true;
      }
    }
  }

  return results;
}

/**
 * Evaluates a Remnant's full reward list + gilded carry-over runes against the live
 * Liquid Verisium reroll cost and PoE 2 Expedition chain meta to advise whether to
 * Keep Best, Take a top carry-over rune (Opulent/Power/Bond/Time), or Reroll.
 */
export function computeRemnantAdvice(
  rows: readonly MatchedExpeditionRow[],
  priceIndex: readonly PriceIndexEntry[],
  rates: ExchangeRates,
  customThresholdChaos: number | null = null,
): RemnantAdvice | null {
  if (rows.length === 0) return null;

  const chaosPerDiv = rates.chaos && rates.chaos > 0 ? rates.chaos : 25;
  const liquidEntry = priceIndex.find(
    (e) => e.normalizedName === "liquid verisium",
  );
  const rerollCostDiv =
    liquidEntry && liquidEntry.primaryValue > 0
      ? liquidEntry.primaryValue
      : null;
  const rerollCost =
    rerollCostDiv != null ? smartCurrencyValue(rerollCostDiv, rates) : null;
  const rerollCostFormatted = rerollCost
    ? formatCompactAmount(rerollCost)
    : null;

  // Auto threshold: at least 2 Chaos and at least 1.5x live Liquid Verisium market cost
  const autoThresholdChaos = Math.max(
    2,
    rerollCostDiv != null
      ? Math.round(rerollCostDiv * chaosPerDiv * 1.5 * 10) / 10
      : 2,
  );
  const thresholdChaos =
    customThresholdChaos != null &&
    Number.isFinite(customThresholdChaos) &&
    customThresholdChaos > 0
      ? customThresholdChaos
      : autoThresholdChaos;
  const thresholdDiv = thresholdChaos / chaosPerDiv;

  // Find best immediate reward row
  let bestRow: MatchedExpeditionRow | null = null;
  for (const r of rows) {
    if (r.totalDiv != null && r.totalDiv > (bestRow?.totalDiv ?? -1)) {
      bestRow = r;
    }
  }
  const bestDiv = bestRow?.totalDiv ?? 0;

  // Find highest-priority gilded carry-over rune across all rows
  let topGreatRune: RuneshapeMeta | null = null;
  let topGreatRow: MatchedExpeditionRow | null = null;
  let topGoodRune: RuneshapeMeta | null = null;

  for (const r of rows) {
    for (const rune of r.gildedRunes) {
      if (rune.rating === "great") {
        const prio = GREAT_RUNE_PRIORITY[rune.name] ?? 99;
        const currPrio = topGreatRune
          ? (GREAT_RUNE_PRIORITY[topGreatRune.name] ?? 99)
          : 999;
        const shouldReplace =
          prio < currPrio ||
          (prio === currPrio &&
            topGreatRow !== bestRow &&
            (r === bestRow ||
              (r.totalDiv ?? -1) > (topGreatRow?.totalDiv ?? -1)));
        if (shouldReplace) {
          topGreatRune = rune;
          topGreatRow = r;
        }
      } else if (rune.rating === "good" && !topGoodRune) {
        topGoodRune = rune;
      }
    }
  }

  const maxSlots = rows.reduce(
    (mx, r) => Math.max(mx, r.recipeRuneCount),
    0,
  );
  const thresholdLabel = `${Number(thresholdChaos.toFixed(1))} c`;

  // 1. Reward exceeds keep threshold
  if (bestRow && bestRow.price && bestDiv >= thresholdDiv) {
    if (
      topGreatRune &&
      topGreatRow &&
      topGreatRow !== bestRow &&
      bestDiv < 0.95
    ) {
      return {
        verdict: "take-reward-or-rune",
        headline: `Keep or ★ ${topGreatRune.name}`,
        reason: `Good reward · ★ ${topGreatRune.name} also propagates`,
        topRune: topGreatRune,
        bestPrice: bestRow.price,
        bestFormatted: bestRow.formattedAmount,
        rerollCost,
        rerollCostFormatted,
        thresholdChaos,
        maxSlots,
      };
    }
    return {
      verdict: "keep-reward",
      headline: "Keep Best",
      reason: topGreatRune
        ? `Valuable reward + ★ ${topGreatRune.name}`
        : `Reward ≥ ${thresholdLabel}`,
      topRune: topGreatRune,
      bestPrice: bestRow.price,
      bestFormatted: bestRow.formattedAmount,
      rerollCost,
      rerollCostFormatted,
      thresholdChaos,
      maxSlots,
    };
  }

  // 2. Low immediate reward, but carries a top-tier propagation rune (Opulent / Power / Bond / Time)
  if (topGreatRune) {
    return {
      verdict: "take-rune",
      headline: `Take ★ ${topGreatRune.name}`,
      reason: `Carries ${topGreatRune.effect} · reroll if already in chain`,
      topRune: topGreatRune,
      bestPrice: bestRow?.price ?? null,
      bestFormatted: bestRow?.formattedAmount ?? null,
      rerollCost,
      rerollCostFormatted,
      thresholdChaos,
      maxSlots,
    };
  }

  // 3. Low visible reward & no great rune — warn before blind-rerolling rare 7-10 slot remnants
  if (maxSlots >= 7) {
    return {
      verdict: "caution-high-slot",
      headline: `Check Scroll (${maxSlots}-Slot)`,
      reason: `Low visible value, but Liquid Verisium randomizes ${maxSlots}-slot count`,
      topRune: topGoodRune,
      bestPrice: bestRow?.price ?? null,
      bestFormatted: bestRow?.formattedAmount ?? null,
      rerollCost,
      rerollCostFormatted,
      thresholdChaos,
      maxSlots,
    };
  }

  // 4. Low reward AND no great carry-over rune -> recommend Liquid Verisium reroll
  return {
    verdict: "reroll",
    headline: "Reroll Remnant",
    reason: topGoodRune
      ? `Only ${topGoodRune.name} · best < ${thresholdLabel}`
      : `No good rune · best < ${thresholdLabel}`,
    topRune: topGoodRune,
    bestPrice: bestRow?.price ?? null,
    bestFormatted: bestRow?.formattedAmount ?? null,
    rerollCost,
    rerollCostFormatted,
    thresholdChaos,
    maxSlots,
  };
}

function buildPriceLookup(
  priceIndex: readonly PriceIndexEntry[],
): Map<string, PriceIndexEntry> {
  const map = new Map<string, PriceIndexEntry>();
  for (const entry of priceIndex) {
    const norm = normalizeLookupName(entry.name);
    const existing = map.get(norm);
    if (!existing || (existing.variant && !entry.variant)) {
      map.set(norm, entry);
    }
  }
  return map;
}

function findBestRecipe(
  parsed: ParsedRewardLine,
  detectedTileCount: number,
  dataset: ExpeditionDatasetIndex,
): IndexedRecipe | null {
  const norm = normalizeLookupName(parsed.name);
  const { baseName } = stripLevelSuffix(parsed.name);
  const normBase = normalizeLookupName(baseName);

  // 1. Exact (name, qty), disambiguating by detected tile count if multiple exist
  const exactQtyList = dataset.byNormNameAndQty.get(`${norm}|${parsed.qty}`);
  if (exactQtyList && exactQtyList.length > 0) {
    return pickBestCandidate(exactQtyList, parsed.qty, detectedTileCount);
  }

  // 2. Exact name (disambiguate by qty, then detected tile count)
  const exactList = dataset.byNormName.get(norm);
  if (exactList && exactList.length > 0) {
    return pickBestCandidate(exactList, parsed.qty, detectedTileCount);
  }

  // 3. Exact base name (ignoring "(Level N)" difference)
  const baseList = dataset.byNormBaseName.get(normBase);
  if (baseList && baseList.length > 0) {
    return pickBestCandidate(baseList, parsed.qty, detectedTileCount);
  }

  // 4. Typo-tolerant Levenshtein fuzzy lookup (strict length-scaled threshold)
  const maxDist = Math.min(4, Math.max(1, Math.floor(normBase.length * 0.2)));
  let best: IndexedRecipe | null = null;
  let bestScore = Infinity;

  for (const candidate of dataset.recipes) {
    const target =
      parsed.level != null ? candidate.normName : candidate.normBaseName;
    const query = parsed.level != null ? norm : normBase;
    if (Math.abs(target.length - query.length) > maxDist) continue;
    const dist = levenshtein(query, target);
    if (dist > maxDist) continue;

    let score = dist * 10;
    if (candidate.recipe.qty !== parsed.qty) score += 2;
    if (
      detectedTileCount > 0 &&
      candidate.recipe.runes.length !== detectedTileCount
    ) {
      score += 3;
    }

    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}

function pickBestCandidate(
  candidates: IndexedRecipe[],
  qty: number,
  detectedTileCount: number,
): IndexedRecipe {
  if (candidates.length === 1) return candidates[0];
  let best = candidates[0];
  let bestPenalty = Infinity;
  for (const c of candidates) {
    let penalty = 0;
    if (c.recipe.qty !== qty) penalty += 10;
    if (detectedTileCount > 0) {
      penalty += Math.abs(c.recipe.runes.length - detectedTileCount);
    }
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      best = c;
    }
  }
  return best;
}

function findBestPrice(
  canonicalName: string,
  parsedName: string,
  priceByNorm: Map<string, PriceIndexEntry>,
  priceIndex: readonly PriceIndexEntry[],
): PriceIndexEntry | null {
  const candidates = [canonicalName];
  if (parsedName !== canonicalName) candidates.push(parsedName);

  // 1. Try exact name first (preserving "(Level 20)" for Uncut Gems & Thaumaturgic Flux)
  for (const name of candidates) {
    const hit = priceByNorm.get(normalizeLookupName(name));
    if (hit) return hit;
  }

  // 2. Fallback: strip "(Level N)" (e.g. "Greater Exalted Orb (Level 20)" -> "Greater Exalted Orb")
  for (const name of candidates) {
    const { baseName, level } = stripLevelSuffix(name);
    if (level != null) {
      const hit = priceByNorm.get(normalizeLookupName(baseName));
      if (hit) return hit;
    }
  }

  // 3. Strict fuzzy fallback against live poe.ninja index
  const query = normalizeLookupName(parsedName);
  if (query.length < 5) return null;
  const maxDist = Math.min(3, Math.max(1, Math.floor(query.length * 0.16)));
  let best: PriceIndexEntry | null = null;
  let bestDist = Infinity;

  for (const entry of priceIndex) {
    const target = normalizeLookupName(entry.name);
    if (Math.abs(target.length - query.length) > maxDist) continue;
    const dist = levenshtein(query, target);
    if (dist <= maxDist && dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }

  return best;
}

function resolveGildedRunes(
  gildedIndices: readonly number[],
  detectedTileCount: number,
  recipeMatch: IndexedRecipe | null,
  dataset: ExpeditionDatasetIndex | null,
): RuneshapeMeta[] {
  if (gildedIndices.length === 0) return [];

  const countMismatch =
    !recipeMatch ||
    !dataset ||
    (detectedTileCount > 0 &&
      detectedTileCount !== recipeMatch.recipe.runes.length) ||
    gildedIndices.some(
      (idx) => idx < 0 || idx >= recipeMatch.recipe.runes.length,
    );

  if (countMismatch) {
    const label =
      gildedIndices.length > 1
        ? `Gilded ×${gildedIndices.length}`
        : "Gilded";
    return [
      {
        name: label,
        tier: "gold",
        rating: "neutral",
        effect: "Gilded carry-over rune detected",
      },
    ];
  }

  const seen = new Set<string>();
  const out: RuneshapeMeta[] = [];

  for (const idx of gildedIndices) {
    const runeName = recipeMatch.recipe.runes[idx];
    if (seen.has(runeName)) continue;
    seen.add(runeName);
    const meta = dataset.runes[runeName];
    if (meta) {
      out.push(meta);
    } else {
      out.push({
        name: runeName,
        tier: "standard",
        rating: "neutral",
        effect: "",
      });
    }
  }

  // Sort notable runes first: great (Opulent -> Power -> Bond -> Time) -> caution -> good -> neutral
  const order: Record<RuneshapeMeta["rating"], number> = {
    great: 0,
    caution: 1,
    good: 2,
    neutral: 3,
  };
  out.sort((a, b) => {
    const diff = order[a.rating] - order[b.rating];
    if (diff !== 0) return diff;
    if (a.rating === "great") {
      return (
        (GREAT_RUNE_PRIORITY[a.name] ?? 99) -
        (GREAT_RUNE_PRIORITY[b.name] ?? 99)
      );
    }
    return 0;
  });
  return out;
}
