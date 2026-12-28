import {
  ItemCategory,
  ItemRarity,
  itemIsModifiable,
  type ParsedItem,
} from "@/parser";
import {
  ARMOUR,
  MARTIAL_WEAPON,
  SHIELD,
  SKILL_GRANTING_AMULETS,
  WEAPON,
  WEAPON_TWO_HANDED_MELEE,
} from "@/parser/meta";
import {
  EXPLICIT_MOD_TYPES,
  INTERNAL_AUGMENT_TYPES,
  ModifierType,
} from "@/parser/modifiers";
import type { ExchangeRates } from "@/web/background/Prices";
import {
  ascendancyPointsByAreaLevel,
  createFilters,
} from "@/web/price-check/filters/create-item-filters";
import {
  createExactStatFilters,
  initUiModFilters,
} from "@/web/price-check/filters/create-stat-filters";
import {
  FilterTag,
  ItemHasEmptyModifier,
  type ItemFilters,
  type StatFilter,
} from "@/web/price-check/filters/interfaces";
import { ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF } from "@/web/price-check/filters/pseudo";
import { isAnointmentEnchant } from "@/web/price-check/filters/pseudo/anointments";
import { getDetailsId } from "@/web/price-check/trends/getDetailsId";

export type PriceLookupFn = (query: {
  ns: string;
  name: string;
  variant?: string;
}) => { primaryValue: number } | null;

export type SmartPlanKind =
  | "skip"
  | "trimmed"
  | "instant-price"
  | "base-instant"
  | "trade-search"
  | "base-trade-search";

export interface SmartStashPlan {
  kind: SmartPlanKind;
  reason: string;
  isRareBase: boolean;
  isSpecialBase: boolean;
  openMods: number;
  keptStatCount: number;
  keptStatLabels: string[];
  instantChaosPrice?: number;
  filters?: ItemFilters;
  stats?: StatFilter[];
  /** Per-filter priority aligned by index with `stats` (used for relaxation fallback). */
  statPriorities?: number[];
}

export interface SmartFilterOptions {
  league: string;
  listingType: "securable" | "any" | "online" | "available" | "onlineleague";
  minPriceThresholdChaos: number;
  findPrice?: PriceLookupFn;
  rates?: ExchangeRates;
}

export interface RelaxedQueryPlan {
  label: string;
  filters: ItemFilters;
  stats: StatFilter[];
  keptStatLabels: string[];
}

const SKIP_CATEGORIES = new Set<ItemCategory>([
  ItemCategory.Currency,
  ItemCategory.DivinationCard,
  ItemCategory.Gem,
  ItemCategory.SkillGem,
  ItemCategory.SupportGem,
  ItemCategory.MetaGem,
  ItemCategory.UncutGem,
  ItemCategory.Map,
  ItemCategory.Waystone,
  ItemCategory.MapFragment,
  ItemCategory.Tablet,
  ItemCategory.Flask,
  ItemCategory.Charm,
  ItemCategory.Tincture,
  ItemCategory.CapturedBeast,
  ItemCategory.MetamorphSample,
  ItemCategory.Invitation,
  ItemCategory.HeistBlueprint,
  ItemCategory.HeistContract,
  ItemCategory.Sentinel,
  ItemCategory.Relic,
  ItemCategory.SanctumRelic,
  ItemCategory.Voidstone,
  ItemCategory.Augment,
  ItemCategory.Wombgift,
  ItemCategory.AbyssJewel,
  ItemCategory.ClusterJewel,
]);

const SPECIAL_RING_BASES = new Set([
  "Breach Ring",
  "Refined Breach Ring",
  "Prismatic Ring",
  "Dusk Ring",
  "Gloam Ring",
  "Penumbra Ring",
  "Tenebrous Ring",
  "Abyssal Signet",
  "Grasping Ring",
  "Oneiric Ring",
  "Vitalic Ring",
  "Biostatic Ring",
  "Kinetic Ring",
  "Mnemonic Ring",
]);

const SPECIAL_AMULET_BASES = new Set([
  "Stellar Amulet",
  "Solar Amulet",
  "Pearlescent Amulet",
  "Distorted Amulet",
  "Twisted Amulet",
  "Veridical Chain",
  "Corona Amulet",
  "Dusk Amulet",
  "Gloam Amulet",
  "Penumbra Amulet",
  "Tenebrous Amulet",
  ...SKILL_GRANTING_AMULETS,
]);

const CASTER_WEAPON_CATEGORIES = new Set<ItemCategory>([
  ItemCategory.Wand,
  ItemCategory.Staff,
  ItemCategory.Sceptre,
]);

const ACCESSORY_OR_QUIVER = new Set<ItemCategory>([
  ItemCategory.Ring,
  ItemCategory.Amulet,
  ItemCategory.Belt,
  ItemCategory.Quiver,
]);

const CASTER_DAMAGE_REFS = new Set<string>([
  "#% increased Spell Damage",
  "#% increased Chaos Damage",
  "#% increased Fire Damage",
  "#% increased Cold Damage",
  "#% increased Lightning Damage",
  "#% increased Spell Physical Damage",
  "Minions deal #% increased Damage",
]);

const ACCESSORY_DAMAGE_REFS = new Set<string>([
  "#% increased Fire Damage",
  "#% increased Cold Damage",
  "#% increased Lightning Damage",
  "#% increased Chaos Damage",
  "#% increased Spell Damage",
  "#% increased Elemental Damage with Attacks",
]);

const IMMUNITY_REFS = new Set<string>([
  "Cannot be Frozen",
  "Immune to Chill",
  "Cannot be Ignited",
  "Cannot be Shocked",
]);

const LOW_VALUE_FRACTURED_REFS = new Set<string>([
  "# to Accuracy Rating",
  "#% increased Attribute Requirements",
  "#% increased Light Radius",
  "Grants # Life per Enemy Hit",
  "Gain # Life per enemy killed",
  "Gain # Mana per enemy killed",
  "#% increased Stun Threshold",
  "#% increased Stun Recovery",
  "# Life Regeneration per second",
  "#% increased Charm Charges gained",
  "#% increased Flask Charges gained",
  "#% reduced Chill Duration on you",
  "#% reduced Ignite Duration on you",
  "#% reduced Shock Duration on you",
  "#% reduced Poison Duration on you",
  "#% reduced Bleeding Duration on you",
]);

const JEWEL_VALUABLE_REFS = new Set<string>([
  "#% total increased maximum Energy Shield",
  "#% increased maximum Energy Shield",
  "#% of Damage is taken from Mana before Life",
  "#% increased Movement Speed",
  "#% increased Skill Speed",
  "#% increased Attack Speed",
  "#% increased Cast Speed",
  "#% increased Critical Hit Chance",
  "#% increased Critical Hit Chance for Spells",
  "#% increased Critical Hit Chance for Attacks",
  "#% increased Critical Damage Bonus",
  "#% increased Critical Damage Bonus for Attack Damage",
  "#% to Critical Damage Bonus",
  "#% increased Spell Damage",
  "#% increased Attack Damage",
  "#% increased Physical Damage",
  "#% increased Fire Damage",
  "#% increased Cold Damage",
  "#% increased Lightning Damage",
  "#% increased Chaos Damage",
  "#% increased Melee Damage",
  "#% increased Projectile Damage",
  "#% increased Damage with Bow Skills",
  "#% increased Elemental Damage with Attacks",
  "#% increased Mana Regeneration Rate",
  "#% increased maximum Mana",
  "#% increased Projectile Speed",
  "#% increased Block chance",
  "#% total Elemental Resistance",
  "#% total to Chaos Resistance",
  "Minions deal #% increased Damage",
  "Minions have #% increased Critical Hit Chance",
  "Minions have #% increased Critical Damage Bonus",
  "Recover #% of maximum Life on Kill",
  "Recover #% of maximum Mana on Kill",
  "Recover #% of maximum Energy Shield on Kill",
]);

const TWO_HAND_MARTIAL = new Set<ItemCategory>([
  ItemCategory.Bow,
  ItemCategory.Crossbow,
  ...WEAPON_TWO_HANDED_MELEE,
]);

const MAX_PRIMARY_RARE_STATS = 5;

export function divToChaos(
  divValue: number,
  rates: ExchangeRates | undefined,
): number | undefined {
  if (!Number.isFinite(divValue) || divValue < 0) return undefined;
  const chaosRate = rates?.chaos;
  if (chaosRate && chaosRate > 0) {
    return divValue * chaosRate;
  }
  return undefined;
}

export function isSpecialRareBase(item: ParsedItem): boolean {
  if (item.rarity === ItemRarity.Unique) return false;
  const ref = item.info.refName;
  if (item.category === ItemCategory.Ring && SPECIAL_RING_BASES.has(ref)) {
    return true;
  }
  if (item.category === ItemCategory.Amulet && SPECIAL_AMULET_BASES.has(ref)) {
    return true;
  }
  if (!item.isCorrupted) {
    if (item.runeforged) return true;
    if (item.isFractured) return true;
    if ((item.quality ?? 0) > 20) return true;
    if (
      item.augmentSockets &&
      item.augmentSockets.current > item.augmentSockets.normal
    ) {
      return true;
    }
  }
  return false;
}

export function isPriceCheckableCategory(
  category: ItemCategory | undefined,
): boolean {
  if (!category || SKIP_CATEGORIES.has(category)) return false;
  return (
    ACCESSORY_OR_QUIVER.has(category) ||
    ARMOUR.has(category) ||
    WEAPON.has(category) ||
    category === ItemCategory.Jewel
  );
}

/**
 * Classifies a parsed stash item into a 0-API action or a trimmed Trade API query.
 * Always produces zero `type: "weight"` stat groups to avoid trade login prompts.
 */
export function buildSmartStashPlan(
  item: ParsedItem,
  opts: SmartFilterOptions,
): SmartStashPlan {
  // High-tier trial coins (Djinn Barya / Inscribed Ultimatum awarding >= 3 Ascendancy points)
  if (item.trials != null) {
    const pts = ascendancyPointsByAreaLevel(
      item.info.refName,
      item.areaLevel ?? 0,
    );
    if (pts >= 3) {
      const filters = createFilters(item, {
        league: opts.league,
        currency: null,
        listingType: opts.listingType,
        collapseListings: "api",
        activateStockFilter: false,
        exact: true,
        useEn: true,
      });
      return {
        kind: "trade-search",
        reason: `${pts}-pt trial coin`,
        isRareBase: false,
        isSpecialBase: false,
        openMods: 0,
        keptStatCount: 0,
        keptStatLabels: [
          `Area Level: ${item.areaLevel ?? 0}+`,
          `${pts} Ascendancy pts`,
        ],
        filters,
        stats: [],
      };
    }
    return {
      kind: "skip",
      reason: `Low-tier trial coin (${pts} pt)`,
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  // Assassin Coins (Prospero's Coin)
  if (item.category === ItemCategory.AssassinCoin) {
    return buildAssassinCoinPlan(item, opts);
  }

  // Unique items (including Unique Jewels like Heart of the Well / Split Personality)
  if (item.rarity === ItemRarity.Unique) {
    return buildUniquePlan(item, opts);
  }

  if (!item.category || SKIP_CATEGORIES.has(item.category)) {
    return {
      kind: "skip",
      reason: "Skipped non-gear item",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  // Non-unique Jewels: skip Normal/Magic to avoid dump-tab noise; smart-filter Rare jewels
  if (item.category === ItemCategory.Jewel) {
    return buildRareJewelPlan(item, opts);
  }

  if (!isPriceCheckableCategory(item.category)) {
    return {
      kind: "skip",
      reason: "Unsupported category",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  const specialBase = isSpecialRareBase(item);
  let ninjaBaseChaos: number | undefined;
  if (opts.findPrice) {
    const detailsId = getDetailsId(item);
    const entry = detailsId ? opts.findPrice(detailsId) : null;
    if (entry) {
      ninjaBaseChaos = divToChaos(entry.primaryValue, opts.rates);
    }
  }
  const valuableNinjaBase =
    ninjaBaseChaos != null && ninjaBaseChaos >= opts.minPriceThresholdChaos;
  const isRareBase = specialBase || valuableNinjaBase;

  // Unidentified items & Normal/Magic items: only check if rare/valuable base
  if (
    item.isUnidentified ||
    item.rarity === ItemRarity.Normal ||
    item.rarity === ItemRarity.Magic
  ) {
    if (isRareBase) {
      return buildBasePlan(
        item,
        opts,
        specialBase,
        ninjaBaseChaos,
        valuableNinjaBase,
        0,
      );
    }

    return {
      kind: "skip",
      reason: item.isUnidentified ? "Unidentified" : "Normal/Magic",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  // Identified Rare item: run category smart filter + priority ranking
  const filters = createFilters(item, {
    league: opts.league,
    currency: null,
    listingType: opts.listingType,
    collapseListings: "api",
    activateStockFilter: false,
    exact: false,
    useEn: true,
  });

  // Preserve special ring/amulet bases (e.g. Mnemonic Ring, Breach Ring, Stellar Amulet)
  // on the primary query so base value is not erased by category-wide search.
  if (
    filters.searchRelaxed &&
    ((item.category === ItemCategory.Ring &&
      SPECIAL_RING_BASES.has(item.info.refName)) ||
      (item.category === ItemCategory.Amulet &&
        SPECIAL_AMULET_BASES.has(item.info.refName)))
  ) {
    filters.searchRelaxed.disabled = true;
  }

  const stats = initUiModFilters(item, {
    searchStatRange: 10,
    defaultAllSelected: false,
  });

  for (const f of stats) {
    f.disabled = true;
  }

  const priorities = new Array<number>(stats.length).fill(0);
  const keptStats = selectSmartStatsForCategory(item, stats, priorities);

  // Extract open modifier count from initUiModFilters's empty-mod pseudo filter
  let openMods = 0;
  const emptyModIdx = stats.findIndex(
    (f) => f.tradeId[0] === "item.has_empty_modifier",
  );
  const emptyModFilter = emptyModIdx >= 0 ? stats[emptyModIdx] : undefined;
  if (
    itemIsModifiable(item) &&
    item.rarity === ItemRarity.Rare &&
    emptyModFilter?.additionalInfo?.emptyModifierInfo
  ) {
    openMods = Math.max(
      0,
      emptyModFilter.additionalInfo.emptyModifierInfo[
        ItemHasEmptyModifier.Any
      ] ?? 0,
    );

    const shouldRequireEmptyMod =
      (openMods >= 2 && keptStats >= 2) ||
      (openMods === 1 && keptStats >= 3 && keptStats <= 4);
    if (shouldRequireEmptyMod && emptyModFilter.roll) {
      const targetMin = Math.min(openMods, 2);
      emptyModFilter.option = { value: ItemHasEmptyModifier.Any };
      emptyModFilter.roll.min = targetMin;
      emptyModFilter.roll.max = undefined;
      emptyModFilter.disabled = false;
      priorities[emptyModIdx] = 20;
    }
  }

  if (keptStats === 0) {
    if (isRareBase) {
      return buildBasePlan(
        item,
        opts,
        specialBase,
        ninjaBaseChaos,
        valuableNinjaBase,
        openMods,
      );
    }

    return {
      kind: "trimmed",
      reason: "All stats below threshold",
      isRareBase: false,
      isSpecialBase: false,
      openMods,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  // Cap primary query to the top MAX_PRIMARY_RARE_STATS highest-priority stats
  // (excluding the empty-modifier filter) so 6-7 stat rares don't immediately 0-hit.
  capActiveStats(stats, priorities, MAX_PRIMARY_RARE_STATS);

  const activeFilters = stats.filter((f) => !f.disabled);
  const keptStatLabels = formatStatLabels(activeFilters);

  return {
    kind: "trade-search",
    reason: isRareBase
      ? `Rare base + ${keptStats} stats`
      : `${keptStats} smart stats`,
    isRareBase,
    isSpecialBase: specialBase,
    openMods,
    keptStatCount: keptStats,
    keptStatLabels,
    filters,
    stats,
    statPriorities: priorities,
  };
}

/**
 * Generates a relaxed fallback trade query when the primary query returned 0 usable
 * non-mine listings. Step 1 drops empty-mod, softens continuous roll mins, and drops
 * the lowest-priority filler stat (when >= 4 active). Step 2 keeps only the top 3
 * highest-priority stats with softened rolls (and relaxes special bases if applicable).
 */
export function relaxSmartStashPlan(
  item: ParsedItem,
  plan: SmartStashPlan,
  step: 1 | 2,
): RelaxedQueryPlan | null {
  if (!plan.filters || !plan.stats) return null;

  const filters = cloneFilters(plan.filters);
  const stats = cloneStats(plan.stats);
  const priorities = plan.statPriorities ?? stats.map(() => 50);

  // Assassin Coins: Step 1 drops roll minimums (keeps both mods present);
  // Step 2 keeps only the higher-priority (named suffix) mod.
  if (item.category === ItemCategory.AssassinCoin) {
    const activeIndices = stats
      .map((f, i) => (!f.disabled ? i : -1))
      .filter((i) => i >= 0);
    if (activeIndices.length === 0) return null;

    if (step === 1) {
      let changed = false;
      for (const i of activeIndices) {
        if (stats[i].roll && stats[i].roll!.min != null) {
          stats[i].roll!.min = undefined;
          stats[i].roll!.max = undefined;
          changed = true;
        }
      }
      if (!changed) return null;
      const active = stats.filter((f) => !f.disabled);
      return {
        label: "Coin mods (any roll)",
        filters,
        stats,
        keptStatLabels: formatStatLabels(active),
      };
    }

    if (step === 2 && activeIndices.length >= 2) {
      activeIndices.sort((a, b) => (priorities[b] ?? 0) - (priorities[a] ?? 0));
      for (let k = 1; k < activeIndices.length; k++) {
        stats[activeIndices[k]].disabled = true;
      }
      const keptIdx = activeIndices[0];
      if (stats[keptIdx].roll) {
        stats[keptIdx].roll!.min = undefined;
        stats[keptIdx].roll!.max = undefined;
      }
      const active = stats.filter((f) => !f.disabled);
      return {
        label: "Coin primary mod",
        filters,
        stats,
        keptStatLabels: formatStatLabels(active),
      };
    }
    return null;
  }

  let changed = false;

  // Step 1: Drop empty-modifier constraint, widen continuous roll floors, and drop
  // the single lowest-priority stat when >= 4 stats are active.
  const emptyFilter = stats.find(
    (f) => !f.disabled && f.tradeId[0] === "item.has_empty_modifier",
  );
  if (emptyFilter) {
    emptyFilter.disabled = true;
    changed = true;
  }

  const softenFactor = step === 1 ? 0.85 : 0.78;
  for (const f of stats) {
    if (f.disabled || !f.roll) continue;
    if (isDiscreteExactFilter(f)) continue;

    if (item.rarity === ItemRarity.Unique) {
      // On Variant uniques (Grip of Kulemak / Heart of the Well), Step 1 softens roll mins
      // to preserve high-roll value before Step 2 drops roll mins to mod-presence only.
      if (f.tag === FilterTag.Variant && f.roll.min != null) {
        if (step === 1 && f.roll.bounds && (f.roll.goodness ?? 0) >= 0.75) {
          const span = f.roll.bounds.max - f.roll.bounds.min;
          const nextMin = Math.max(
            f.roll.bounds.min,
            Math.floor(f.roll.value - span * 0.35),
          );
          if (typeof f.roll.min === "number" && nextMin < f.roll.min) {
            f.roll.min = nextMin;
            changed = true;
            continue;
          }
        }
        f.roll.min = undefined;
        f.roll.max = undefined;
        changed = true;
        continue;
      }
      if (f.roll.bounds) {
        const span = f.roll.bounds.max - f.roll.bounds.min;
        const deltaPct = step === 1 ? 0.25 : 0.4;
        const nextMin = Math.max(
          f.roll.bounds.min,
          Math.floor(f.roll.value - span * deltaPct),
        );
        if (typeof f.roll.min === "number" && nextMin < f.roll.min) {
          f.roll.min = nextMin;
          changed = true;
        }
        continue;
      }
    }

    if (typeof f.roll.min === "number" && f.roll.value > 0) {
      const nextMin = f.roll.dp
        ? Number((f.roll.value * softenFactor).toFixed(2))
        : Math.floor(f.roll.value * softenFactor);
      if (nextMin < f.roll.min && nextMin > 0) {
        f.roll.min = nextMin;
        changed = true;
      }
    }
  }

  const activeIndices = stats
    .map((f, i) => (!f.disabled ? i : -1))
    .filter((i) => i >= 0);

  if (step === 1) {
    const isVariantUnique =
      item.rarity === ItemRarity.Unique &&
      stats.some((f) => !f.disabled && f.tag === FilterTag.Variant);
    // On variant uniques where Step 1 already dropped roll minimums, test the full
    // variant mod combo at any roll before dropping a variant mod in Step 2.
    if (activeIndices.length >= 4 && !(isVariantUnique && changed)) {
      activeIndices.sort(
        (a, b) =>
          (priorities[a] ?? 0) - (priorities[b] ?? 0) ||
          (stats[a].roll?.goodness ?? 0.5) - (stats[b].roll?.goodness ?? 0.5),
      );
      stats[activeIndices[0]].disabled = true;
      changed = true;
    } else if (
      item.rarity !== ItemRarity.Unique &&
      filters.searchRelaxed?.disabled &&
      !SKILL_GRANTING_AMULETS.has(item.info.refName)
    ) {
      filters.searchRelaxed.disabled = false;
      changed = true;
    }
  } else if (step === 2) {
    // Keep at most top 3 highest-priority stats (or top 2 if we already had <= 3)
    const targetMax = activeIndices.length > 3 ? 3 : Math.max(1, activeIndices.length - 1);
    if (activeIndices.length > targetMax) {
      activeIndices.sort(
        (a, b) =>
          (priorities[b] ?? 0) - (priorities[a] ?? 0) ||
          (stats[b].roll?.goodness ?? 0.5) - (stats[a].roll?.goodness ?? 0.5),
      );
      for (let k = targetMax; k < activeIndices.length; k++) {
        stats[activeIndices[k]].disabled = true;
      }
      changed = true;
    }

    // For non-skill-granting Rares with a locked special base, also relax base -> category on step 2
    if (
      item.rarity !== ItemRarity.Unique &&
      filters.searchRelaxed?.disabled &&
      !SKILL_GRANTING_AMULETS.has(item.info.refName)
    ) {
      filters.searchRelaxed.disabled = false;
      changed = true;
    }
  }

  const finalActive = stats.filter((f) => !f.disabled);
  if (!changed) return null;
  if (
    finalActive.length === 0 &&
    item.rarity !== ItemRarity.Unique &&
    !plan.isRareBase
  ) {
    return null;
  }

  return {
    label: step === 1 ? "Relaxed filters" : "Core stats fallback",
    filters,
    stats,
    keptStatLabels: formatStatLabels(finalActive),
  };
}

function buildAssassinCoinPlan(
  item: ParsedItem,
  opts: SmartFilterOptions,
): SmartStashPlan {
  if (item.isUnidentified) {
    return {
      kind: "skip",
      reason: "Unidentified coin",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  if (item.statsByType.length === 0 && opts.findPrice) {
    const detailsId = getDetailsId(item);
    const entry = detailsId ? opts.findPrice(detailsId) : null;
    const chaos = entry ? divToChaos(entry.primaryValue, opts.rates) : undefined;
    if (chaos != null && Number.isFinite(chaos)) {
      return {
        kind: "instant-price",
        reason: "poe.ninja coin",
        isRareBase: false,
        isSpecialBase: false,
        openMods: 0,
        keptStatCount: 0,
        keptStatLabels: [],
        instantChaosPrice: chaos,
      };
    }
  }

  const filters = createFilters(item, {
    league: opts.league,
    currency: null,
    listingType: opts.listingType,
    collapseListings: "api",
    activateStockFilter: false,
    exact: true,
    useEn: true,
  });

  const stats = createExactStatFilters(item, item.statsByType, {
    searchStatRange: 10,
    defaultAllSelected: false,
  });

  const coinTags = new Set<FilterTag>([
    FilterTag.Implicit,
    FilterTag.Explicit,
    FilterTag.Enchant,
  ]);
  const priorities = new Array<number>(stats.length).fill(0);

  // Enable ALL non-hidden coin mods (both prefix + named suffix define a Prospero's Coin's
  // market value), and soften exact percent=0 rolls forced by Magic+Corrupted so near-roll
  // comps are included instead of over-tight 0-2 listing pools.
  for (let i = 0; i < stats.length; i++) {
    const f = stats[i];
    if (f.hidden || !coinTags.has(f.tag)) {
      f.disabled = true;
      continue;
    }
    f.disabled = false;
    const hasNamedMod = f.sources.some((s) => Boolean(s.modifier.info.name));
    priorities[i] = hasNamedMod ? 100 : 70;

    if (f.roll && f.roll.value > 0 && !isDiscreteExactFilter(f)) {
      const v = f.roll.value;
      const g = f.roll.goodness ?? 0.5;
      if (v <= 3 && !f.roll.dp) {
        f.roll.min = v;
      } else {
        const factor = g >= 0.9 ? 0.92 : 0.8;
        f.roll.min = f.roll.dp
          ? Number((v * factor).toFixed(1))
          : Math.max(1, Math.floor(v * factor));
      }
      f.roll.max = undefined;
    }
  }

  const active = stats.filter((f) => !f.disabled);
  return {
    kind: "trade-search",
    reason:
      active.length > 0
        ? `Assassin Coin (${active.length} mods)`
        : "Assassin Coin",
    isRareBase: false,
    isSpecialBase: false,
    openMods: 0,
    keptStatCount: active.length,
    keptStatLabels: formatStatLabels(active),
    filters,
    stats,
    statPriorities: priorities,
  };
}

function buildUniquePlan(
  item: ParsedItem,
  opts: SmartFilterOptions,
): SmartStashPlan {
  const filters = createFilters(item, {
    league: opts.league,
    currency: null,
    listingType: opts.listingType,
    collapseListings: "api",
    activateStockFilter: false,
    exact: false,
    useEn: true,
  });

  const stats = initUiModFilters(item, {
    searchStatRange: 10,
    defaultAllSelected: false,
  });

  const isMutated = Boolean(item.isMutated);
  const isRuneforged = Boolean(item.runeforged);
  const isTwiceCorrupted = Boolean(item.isCorrupted?.twice);
  const hasExtraSockets = Boolean(
    item.augmentSockets &&
      item.augmentSockets.current > item.augmentSockets.normal,
  );

  const corruptedEnchants = stats.filter(
    (f) =>
      !f.hidden &&
      (f.tag === FilterTag.Corrupted ||
        (f.tag === FilterTag.Enchant && !isAnointmentEnchant(f))),
  );
  const variantMods = stats.filter(
    (f) =>
      !f.hidden &&
      f.tag === FilterTag.Variant &&
      f.statRef !== "# Intelligence Requirement",
  );
  const highLevelSkills = stats.filter(
    (f) =>
      !f.hidden &&
      f.tag === FilterTag.Skill &&
      f.roll != null &&
      f.roll.value >= 19,
  );

  const highRollExplicit = stats.filter(
    (f) =>
      !f.hidden &&
      (f.tag === FilterTag.Explicit || f.tag === FilterTag.Implicit) &&
      f.roll?.bounds != null &&
      f.roll.goodness != null &&
      f.roll.goodness >= 0.85,
  );
  const hasMaxSkillRoll = highRollExplicit.some(
    (f) => isSkillLevelFilter(f) && (f.roll?.goodness ?? 0) >= 0.95,
  );
  const hasExceptionalRolls =
    highRollExplicit.length >= 2 || hasMaxSkillRoll;

  const needsTradeSearch =
    isMutated ||
    isRuneforged ||
    isTwiceCorrupted ||
    hasExtraSockets ||
    corruptedEnchants.length > 0 ||
    variantMods.length > 0 ||
    highLevelSkills.length > 0 ||
    hasExceptionalRolls;

  // Ordinary non-special Unique -> fast 0-API poe.ninja lookup
  if (!needsTradeSearch && opts.findPrice) {
    const detailsId = getDetailsId(item);
    const entry = detailsId ? opts.findPrice(detailsId) : null;
    const chaos = entry ? divToChaos(entry.primaryValue, opts.rates) : undefined;
    if (chaos != null && Number.isFinite(chaos)) {
      return {
        kind: "instant-price",
        reason: "poe.ninja unique",
        isRareBase: false,
        isSpecialBase: false,
        openMods: 0,
        keptStatCount: 0,
        keptStatLabels: [],
        instantChaosPrice: chaos,
      };
    }
  }

  for (const f of stats) {
    f.disabled = true;
  }
  const priorities = new Array<number>(stats.length).fill(0);

  const enableUniqueStat = (f: StatFilter, prio: number) => {
    const idx = stats.indexOf(f);
    if (idx === -1) return;
    f.disabled = false;
    priorities[idx] = Math.max(priorities[idx], prio);
  };

  // 1. Corrupted / Vaal enchants (e.g. +1 Minion Skills on Crown of Eyes)
  for (const f of corruptedEnchants) {
    if (f.roll && isDiscreteExactFilter(f)) {
      f.roll.min = f.roll.value;
      f.roll.max = undefined;
    }
    enableUniqueStat(f, 100);
  }

  // 2. Mutated / Vaal unique mods
  if (isMutated) {
    for (const f of stats) {
      if (!f.hidden && f.tag === FilterTag.Mutated) {
        enableUniqueStat(f, 95);
      }
    }
  }

  // 3. Variant / random-pool uniques (Grip of Kulemak, Heart of the Well, Split Personality, etc.)
  if (variantMods.length > 0) {
    // Include non-hidden pseudo mods on fixedStats uniques (e.g. Movement Speed on Heart of the Well)
    const pseudoVariants = item.info.unique?.fixedStats
      ? stats.filter((f) => !f.hidden && f.tag === FilterTag.Pseudo)
      : [];
    const allVar = [...variantMods, ...pseudoVariants];
    for (const f of allVar) {
      if (f.roll && !isDiscreteExactFilter(f)) {
        const g = f.roll.goodness ?? 0.5;
        const span = f.roll.bounds
          ? f.roll.bounds.max - f.roll.bounds.min
          : 0;
        if (f.roll.bounds && (g >= 0.99 || (span <= 2 && g >= 0.8))) {
          f.roll.min = f.roll.value;
          f.roll.max = undefined;
        } else if (g < 0.75) {
          // For multi-variant uniques, match mod presence rather than over-constraining average rolls
          f.roll.min = undefined;
          f.roll.max = undefined;
        } else if (f.roll.bounds) {
          f.roll.min = Math.max(
            f.roll.bounds.min,
            Math.floor(f.roll.value - span * 0.15),
          );
          f.roll.max = undefined;
        }
      }
      const isTopMod =
        f.statRef === "#% increased Movement Speed" ||
        isGainExtraDamageRef(f.statRef) ||
        f.statRef.includes("Critical") ||
        f.statRef.includes("Skill Speed") ||
        f.statRef.includes("Deflection") ||
        f.statRef.includes("starting point") ||
        f.roll == null;
      enableUniqueStat(f, isRuneforged ? 96 : isTopMod ? 90 : 65);
    }
  }

  // 4. High-level granted skills (e.g. Level 20 Archmage + Mana Tempest on The Thaumic Draw)
  for (const f of highLevelSkills) {
    if (f.roll) {
      f.roll.min = f.roll.value;
      f.roll.max = undefined;
    }
    enableUniqueStat(f, 100);
  }

  // 5. Runeforged / Runemastered uniques (e.g. Runemastered Mjölner, Atziri's Disdain)
  if (isRuneforged) {
    if (item.category && WEAPON.has(item.category)) {
      const pdps = stats.find((f) => f.tradeId[0] === "item.physical_dps");
      const edps = stats.find((f) => f.tradeId[0] === "item.elemental_dps");
      const tdps = stats.find((f) => f.tradeId[0] === "item.total_dps");
      const pdpsVal = pdps?.roll?.value ?? 0;
      const edpsVal = edps?.roll?.value ?? 0;
      const totalVal = tdps?.roll?.value ?? pdpsVal + edpsVal;

      if (pdps && pdpsVal > 0 && pdpsVal >= totalVal * 0.65) {
        if (pdps.roll) {
          pdps.roll.min = Math.floor(pdpsVal * 0.92);
          pdps.roll.max = undefined;
        }
        enableUniqueStat(pdps, 95);
      } else if (edps && edpsVal > 0 && edpsVal >= totalVal * 0.5) {
        if (edps.roll) {
          edps.roll.min = Math.floor(edpsVal * 0.92);
          edps.roll.max = undefined;
        }
        enableUniqueStat(edps, 95);
      } else if (tdps && totalVal > 0) {
        if (tdps.roll) {
          tdps.roll.min = Math.floor(totalVal * 0.92);
          tdps.roll.max = undefined;
        }
        enableUniqueStat(tdps, 95);
      }
    } else if (item.category && ARMOUR.has(item.category)) {
      for (const id of [
        "item.energy_shield",
        "item.runic_ward",
        "item.armour",
        "item.evasion_rating",
      ]) {
        const f = stats.find((s) => s.tradeId[0] === id);
        if (f?.roll && f.roll.value > 0) {
          f.roll.min = Math.floor(f.roll.value * 0.92);
          f.roll.max = undefined;
          enableUniqueStat(f, 85);
        }
      }
    }

    // Also include max/near-max +Level of Skills on Runemastered uniques (e.g. +4 Lightning Mjölner)
    for (const f of stats) {
      if (
        !f.hidden &&
        isSkillLevelFilter(f) &&
        f.roll &&
        (f.roll.goodness ?? 0) >= 0.8
      ) {
        f.roll.min = f.roll.value;
        f.roll.max = undefined;
        enableUniqueStat(f, 95);
      }
    }
  }

  // 6. Exceptional high-rolled standard uniques (e.g. triple near-perfect Cloak of Defiance)
  if (
    hasExceptionalRolls &&
    variantMods.length === 0 &&
    !isRuneforged &&
    corruptedEnchants.length === 0 &&
    !hasExtraSockets
  ) {
    for (const f of highRollExplicit) {
      if (f.roll?.bounds) {
        if (isSkillLevelFilter(f)) {
          f.roll.min = f.roll.value;
        } else {
          const span = f.roll.bounds.max - f.roll.bounds.min;
          f.roll.min = Math.max(
            f.roll.bounds.min,
            Math.floor(f.roll.value - span * 0.15),
          );
        }
        f.roll.max = undefined;
        enableUniqueStat(f, isSkillLevelFilter(f) ? 95 : 70);
      }
    }
  }

  // Cap active filters on multi-variant uniques (e.g. 5-mod Grip of Kulemak -> top 4)
  capActiveStats(stats, priorities, 4);

  const active = stats.filter((f) => !f.disabled);
  const reasons: string[] = [];
  if (isMutated) reasons.push("Mutated");
  if (isRuneforged) reasons.push(item.runeforged!);
  if (corruptedEnchants.length > 0) reasons.push("Corrupt enchant");
  if (hasExtraSockets) reasons.push(`${item.augmentSockets!.current} sockets`);
  if (variantMods.length > 0) reasons.push("Variant unique");
  if (highLevelSkills.length > 0) reasons.push("High-lvl skill");
  if (reasons.length === 0 && hasExceptionalRolls) reasons.push("High-roll unique");
  if (reasons.length === 0) reasons.push("Unindexed unique");

  return {
    kind: "trade-search",
    reason: reasons.join(" + "),
    isRareBase: false,
    isSpecialBase: false,
    openMods: 0,
    keptStatCount: active.length,
    keptStatLabels: formatStatLabels(active),
    filters,
    stats,
    statPriorities: priorities,
  };
}

function buildRareJewelPlan(
  item: ParsedItem,
  opts: SmartFilterOptions,
): SmartStashPlan {
  if (item.isUnidentified || item.rarity !== ItemRarity.Rare) {
    return {
      kind: "skip",
      reason: "Normal/Magic jewel",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  const filters = createFilters(item, {
    league: opts.league,
    currency: null,
    listingType: opts.listingType,
    collapseListings: "api",
    activateStockFilter: false,
    exact: false,
    useEn: true,
  });
  const stats = initUiModFilters(item, {
    searchStatRange: 10,
    defaultAllSelected: false,
  });

  for (const f of stats) {
    f.disabled = true;
  }
  const priorities = new Array<number>(stats.length).fill(0);
  let kept = 0;

  for (let i = 0; i < stats.length; i++) {
    const f = stats[i];
    if (f.hidden) continue;
    const v = signedRoll(f);
    if (v != null && v <= 0) continue;

    const isValuable =
      JEWEL_VALUABLE_REFS.has(f.statRef) ||
      isGainExtraDamageRef(f.statRef) ||
      f.statRef.includes("Critical Damage Bonus") ||
      f.statRef.includes("Critical Hit Chance") ||
      f.statRef.includes("Attack Speed") ||
      f.statRef.includes("Cast Speed") ||
      f.statRef.includes("Skill Speed") ||
      f.statRef.includes("Magnitude of");

    if (!isValuable) continue;

    f.disabled = false;
    kept++;
    const isCore =
      f.statRef === "#% total increased maximum Energy Shield" ||
      f.statRef === "#% increased maximum Energy Shield" ||
      f.statRef === "#% of Damage is taken from Mana before Life" ||
      f.statRef === "#% increased Movement Speed" ||
      isGainExtraDamageRef(f.statRef) ||
      f.statRef.includes("Critical");
    priorities[i] = isCore ? 95 : 65;

    if (f.roll && f.roll.value > 0) {
      if (f.roll.value <= 4) {
        f.roll.min = f.roll.value;
      } else {
        f.roll.min = Math.max(1, Math.floor(f.roll.value * 0.85));
      }
      f.roll.max = undefined;
    }
  }

  if (kept < 3) {
    return {
      kind: "trimmed",
      reason: `Rare jewel (${kept} good mods)`,
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: kept,
      keptStatLabels: [],
    };
  }

  capActiveStats(stats, priorities, 4);
  const active = stats.filter((f) => !f.disabled);
  return {
    kind: "trade-search",
    reason: `Rare jewel (${active.length} stats)`,
    isRareBase: false,
    isSpecialBase: false,
    openMods: 0,
    keptStatCount: active.length,
    keptStatLabels: formatStatLabels(active),
    filters,
    stats,
    statPriorities: priorities,
  };
}

function buildBasePlan(
  item: ParsedItem,
  opts: SmartFilterOptions,
  specialBase: boolean,
  ninjaBaseChaos: number | undefined,
  valuableNinjaBase: boolean,
  openMods: number,
): SmartStashPlan {
  if (ninjaBaseChaos != null && valuableNinjaBase && !item.isFractured) {
    return {
      kind: "base-instant",
      reason: specialBase ? "Special base" : "Valuable base",
      isRareBase: true,
      isSpecialBase: specialBase,
      openMods,
      keptStatCount: 0,
      keptStatLabels: [],
      instantChaosPrice: ninjaBaseChaos,
    };
  }

  const exactFilters = createFilters(item, {
    league: opts.league,
    currency: null,
    listingType: opts.listingType,
    collapseListings: "api",
    activateStockFilter: false,
    exact: true,
    useEn: true,
  });
  const exactStats =
    item.isFractured && !item.isUnidentified
      ? createExactStatFilters(item, item.statsByType, {
          searchStatRange: 10,
          defaultAllSelected: false,
        })
      : [];

  // Disable junk fractured mods and invalid empty-mod rolls on fractured bases
  for (const f of exactStats) {
    if (
      f.tradeId[0] === "item.has_empty_modifier" &&
      (f.roll?.value ?? 0) <= 0
    ) {
      f.disabled = true;
    } else if (LOW_VALUE_FRACTURED_REFS.has(f.statRef)) {
      f.disabled = true;
    }
  }

  const activeExact = exactStats.filter((f) => !f.disabled);
  return {
    kind: "base-trade-search",
    reason: item.isFractured ? "Fractured base" : "Rare crafting base",
    isRareBase: true,
    isSpecialBase: specialBase,
    openMods,
    keptStatCount: activeExact.length,
    keptStatLabels: formatStatLabels(activeExact),
    filters: exactFilters,
    stats: exactStats,
    statPriorities: exactStats.map((f) =>
      f.tag === FilterTag.Fractured ? 100 : 50,
    ),
  };
}

function selectSmartStatsForCategory(
  item: ParsedItem,
  stats: StatFilter[],
  priorities: number[],
): number {
  const category = item.category!;
  let kept = 0;

  const enable = (
    idx: number,
    prio: number,
    opts?: { exactMin?: boolean; customMin?: number },
  ) => {
    const f = stats[idx];
    if (opts?.exactMin && f.roll) {
      f.roll.min = f.roll.value;
      f.roll.max = undefined;
    } else if (opts?.customMin != null && f.roll) {
      f.roll.min = opts.customMin;
      f.roll.max = undefined;
    }
    if (f.disabled) {
      f.disabled = false;
      kept++;
    }
    priorities[idx] = Math.max(priorities[idx], prio);
  };

  if (ACCESSORY_OR_QUIVER.has(category)) {
    for (let i = 0; i < stats.length; i++) {
      const f = stats[i];
      if (f.hidden) continue;
      const v = signedRoll(f);

      if (f.statRef === "#% total Elemental Resistance" && v != null && v >= 25) {
        enable(i, 35);
      } else if (
        f.statRef === "#% total to Chaos Resistance" &&
        qualifiesChaosRes(f)
      ) {
        enable(i, 65);
      } else if (f.statRef === "+# total to Attributes" && v != null && v >= 18) {
        enable(i, 35);
      } else if (
        f.statRef === ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF &&
        v != null &&
        v >= 12
      ) {
        enable(i, 65);
      } else if (
        f.statRef === "Adds # to # Physical Damage to Attacks" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 7
      ) {
        enable(i, 60);
      } else if (isRarityFilter(f) && v != null && v >= 15) {
        enable(i, 65);
      } else if (f.statRef === "+# total maximum Life" && v != null && v >= 60) {
        enable(i, 65);
      } else if (
        f.statRef === "+# total maximum Mana" &&
        v != null &&
        v >= 110
      ) {
        enable(i, 80);
      } else if (
        f.statRef === "#% increased maximum Mana" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 5
      ) {
        enable(i, 95);
      } else if (
        f.statRef === "#% increased Mana Regeneration Rate" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 45
      ) {
        enable(i, 65);
      } else if (
        f.statRef === "+# total maximum Energy Shield" &&
        v != null &&
        v >= 35
      ) {
        enable(i, 70);
      } else if (
        (f.statRef === "#% total increased maximum Energy Shield" ||
          f.statRef === "#% increased maximum Energy Shield") &&
        v != null &&
        v >= 18
      ) {
        enable(i, 80);
      } else if (isSpiritFilter(f) && v != null && v >= 25) {
        enable(i, 95);
      } else if (
        (category === ItemCategory.Amulet || category === ItemCategory.Quiver) &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 1
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        f.statRef === "#% to Quality of all Skills" &&
        v != null &&
        v >= 3
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        category === ItemCategory.Amulet &&
        f.tag === FilterTag.Skill &&
        f.roll
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        category === ItemCategory.Belt &&
        f.statRef === "Has # Charm Slot" &&
        v != null &&
        v >= 2
      ) {
        enable(i, 90, { exactMin: true });
      } else if (
        (f.statRef === "#% increased Critical Damage Bonus" ||
          f.statRef === "#% to Critical Damage Bonus") &&
        v != null &&
        v >= 20
      ) {
        enable(i, 75);
      } else if (
        (f.statRef === "#% increased Critical Hit Chance" ||
          f.statRef === "#% increased Critical Hit Chance for Attacks" ||
          f.statRef === "#% increased Critical Hit Chance for Spells") &&
        v != null &&
        v >= 15
      ) {
        enable(i, 70);
      } else if (
        f.statRef === "#% increased Cast Speed" &&
        v != null &&
        v >= 14
      ) {
        enable(i, 70);
      } else if (
        f.statRef === "#% increased Attack Speed" &&
        v != null &&
        v >= 8
      ) {
        enable(i, 75);
      } else if (
        ACCESSORY_DAMAGE_REFS.has(f.statRef) &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 25
      ) {
        enable(i, 60);
      } else if (
        category === ItemCategory.Quiver &&
        f.statRef === "#% increased Damage with Bow Skills" &&
        v != null &&
        v >= 30
      ) {
        enable(i, 85);
      } else if (
        category === ItemCategory.Quiver &&
        f.statRef === "#% increased Projectile Speed" &&
        v != null &&
        v >= 25
      ) {
        enable(i, 80);
      } else if (isGainExtraDamageRef(f.statRef) && v != null && v >= 8) {
        enable(i, 85);
      } else if (
        f.statRef === "#% of Damage is taken from Mana before Life" &&
        v != null &&
        v >= 5
      ) {
        enable(i, 90);
      }
    }
    enableHighValueFracturedMods(item, stats, priorities, enable);
    return kept;
  }

  if (WEAPON.has(category)) {
    if (MARTIAL_WEAPON.has(category)) {
      const dpsFloor = TWO_HAND_MARTIAL.has(category) ? 200 : 140;
      const totalIdx = stats.findIndex((f) => f.tradeId[0] === "item.total_dps");
      const pdpsIdx = stats.findIndex(
        (f) => f.tradeId[0] === "item.physical_dps",
      );
      const edpsIdx = stats.findIndex(
        (f) => f.tradeId[0] === "item.elemental_dps",
      );
      const critIdx = stats.findIndex((f) => f.tradeId[0] === "item.crit");
      const apsIdx = stats.findIndex((f) => f.tradeId[0] === "item.aps");

      const totalDpsFilter = totalIdx >= 0 ? stats[totalIdx] : undefined;
      const pdpsFilter = pdpsIdx >= 0 ? stats[pdpsIdx] : undefined;
      const edpsFilter = edpsIdx >= 0 ? stats[edpsIdx] : undefined;
      const pdpsVal = pdpsFilter?.roll?.value ?? 0;
      const edpsVal = edpsFilter?.roll?.value ?? 0;
      const effectiveTotalDps =
        totalDpsFilter?.roll?.value ?? pdpsVal + edpsVal;

      if (effectiveTotalDps >= dpsFloor) {
        if (totalDpsFilter && totalDpsFilter.sources.length > 0) {
          enable(totalIdx, 100);
        }
        if (
          pdpsFilter &&
          pdpsFilter.sources.length > 0 &&
          !pdpsFilter.hidden &&
          pdpsVal / effectiveTotalDps >= 0.67
        ) {
          enable(pdpsIdx, 95);
        }
        if (
          edpsFilter &&
          edpsFilter.sources.length > 0 &&
          !edpsFilter.hidden &&
          edpsVal / effectiveTotalDps >= 0.15
        ) {
          enable(edpsIdx, 90);
        }
      }

      // Local Critical Hit Chance on weapons with explicit/crafted/fractured crit mod
      if (
        critIdx >= 0 &&
        !stats[critIdx].hidden &&
        stats[critIdx].roll &&
        hasPositiveNonAugmentSource(stats[critIdx].sources)
      ) {
        const critVal = stats[critIdx].roll!.value;
        enable(critIdx, 95, {
          customMin: Number((critVal * 0.94).toFixed(2)),
        });
      }

      // Local Attack Speed on weapons with high explicit AS (>= 18%)
      if (
        apsIdx >= 0 &&
        !stats[apsIdx].hidden &&
        stats[apsIdx].roll &&
        hasPositiveNonAugmentSource(stats[apsIdx].sources)
      ) {
        const asModVal = stats[apsIdx].sources.reduce((sum, s) => {
          if (INTERNAL_AUGMENT_TYPES.has(s.modifier.info.type)) return sum;
          return sum + (s.stat.roll?.value ?? s.contributes?.value ?? 0);
        }, 0);
        if (asModVal >= 18) {
          const apsVal = stats[apsIdx].roll!.value;
          enable(apsIdx, 60, {
            customMin: Number((apsVal * 0.94).toFixed(2)),
          });
        }
      }

      for (let i = 0; i < stats.length; i++) {
        const f = stats[i];
        if (f.hidden) continue;
        const v = signedRoll(f);
        if (isSkillLevelFilter(f) && v != null && v >= 2) {
          enable(i, 95, { exactMin: true });
        } else if (
          f.statRef ===
            "Bow Attacks have #% Surpassing chance to fire an additional Projectile" &&
          f.tag === FilterTag.Explicit &&
          v != null &&
          v >= 100
        ) {
          enable(i, 100);
        } else if (
          f.statRef ===
            "Bow Attacks have #% Surpassing chance to fire an additional Projectile" &&
          f.tag === FilterTag.Implicit &&
          v != null &&
          v >= 50
        ) {
          enable(i, 92, { exactMin: true });
        } else if (
          f.statRef === "Bow Attacks fire # additional Arrows" &&
          (f.tag === FilterTag.Explicit || f.tag === FilterTag.Implicit) &&
          v != null &&
          v >= 1
        ) {
          enable(i, 100, { exactMin: true });
        } else if (isGainExtraDamageRef(f.statRef) && v != null && v >= 15) {
          enable(i, 85);
        } else if (
          (f.statRef === "#% increased Critical Damage Bonus" ||
            f.statRef === "#% to Critical Damage Bonus") &&
          v != null &&
          v >= 20
        ) {
          enable(i, 70);
        } else if (
          f.statRef === "#% increased Elemental Damage with Attacks" &&
          v != null &&
          v >= 50
        ) {
          enable(i, 70);
        }
      }
      return kept;
    }

    if (CASTER_WEAPON_CATEGORIES.has(category)) {
      for (let i = 0; i < stats.length; i++) {
        const f = stats[i];
        if (f.hidden) continue;
        const v = signedRoll(f);
        if (
          (f.tradeId[0] === "item.spirit" || isSpiritFilter(f)) &&
          v != null &&
          v >= 25
        ) {
          enable(i, 95);
        } else if (isSkillLevelFilter(f) && v != null && v >= 2) {
          enable(i, 100, { exactMin: true });
        } else if (isGainExtraDamageRef(f.statRef) && v != null && v >= 12) {
          enable(i, 90);
        } else if (CASTER_DAMAGE_REFS.has(f.statRef) && v != null && v >= 50) {
          enable(i, 75);
        } else if (
          f.statRef === "#% increased Cast Speed" &&
          v != null &&
          v >= 15
        ) {
          enable(i, 75);
        } else if (
          (f.statRef === "#% increased Critical Hit Chance for Spells" ||
            f.statRef === "#% to Spell Critical Hit Chance") &&
          v != null &&
          v >= 35
        ) {
          enable(i, 75);
        } else if (
          (f.statRef === "#% increased Critical Damage Bonus" ||
            f.statRef === "#% to Critical Damage Bonus") &&
          v != null &&
          v >= 20
        ) {
          enable(i, 70);
        } else if (
          (f.statRef === "+# total maximum Mana" ||
            f.statRef === "# to maximum Mana") &&
          v != null &&
          v >= 80
        ) {
          enable(i, 55);
        } else if (
          f.statRef === "#% increased maximum Mana" &&
          v != null &&
          v >= 6
        ) {
          enable(i, 80);
        } else if (
          f.statRef === "Allies in your Presence deal #% increased Damage" &&
          v != null &&
          v >= 35
        ) {
          enable(i, 75);
        } else if (
          (f.statRef === "Allies in your Presence have #% increased Attack Speed" ||
            f.statRef === "Allies in your Presence have #% increased Cast Speed") &&
          v != null &&
          v >= 10
        ) {
          enable(i, 70);
        }
      }
      return kept;
    }

    return kept;
  }

  if (ARMOUR.has(category)) {
    const isBody = category === ItemCategory.BodyArmour;
    const isGlovesOrBoots =
      category === ItemCategory.Boots || category === ItemCategory.Gloves;
    const isBodyOrShield = isBody || SHIELD.has(category);

    const arFloor = isBody ? 400 : isGlovesOrBoots ? 140 : 180;
    const evFloor = isBody ? 400 : isGlovesOrBoots ? 140 : 180;
    const esFloor = isBody ? 180 : isGlovesOrBoots ? 60 : 80;
    const wardFloor = isBody ? 150 : isGlovesOrBoots ? 55 : 70;
    const lifeFloor = isBodyOrShield ? 85 : 60;

    for (let i = 0; i < stats.length; i++) {
      const f = stats[i];
      if (f.hidden) continue;
      const v = signedRoll(f);
      const id = f.tradeId[0];

      if (
        id === "item.armour" &&
        f.sources.length > 0 &&
        v != null &&
        v >= arFloor
      ) {
        enable(i, 90);
      } else if (
        id === "item.evasion_rating" &&
        f.sources.length > 0 &&
        v != null &&
        v >= evFloor
      ) {
        enable(i, 90);
      } else if (
        id === "item.energy_shield" &&
        f.sources.length > 0 &&
        v != null &&
        v >= esFloor
      ) {
        enable(i, 90);
      } else if (id === "item.runic_ward" && v != null && v >= wardFloor) {
        // Runic Ward is an innate Runeforged property and often has sources.length === 0
        enable(i, 85, { customMin: Math.floor(v * 0.88) });
      } else if (
        f.statRef === "+# total maximum Life" &&
        v != null &&
        v >= lifeFloor
      ) {
        enable(i, 70);
      } else if (
        f.statRef === "+# total maximum Mana" &&
        v != null &&
        v >= 85
      ) {
        enable(i, 55);
      } else if (isSpiritFilter(f) && v != null && v >= 25) {
        enable(i, 95);
      } else if (f.statRef === "+# total to Attributes" && v != null && v >= 18) {
        enable(i, 40);
      } else if (
        f.statRef === "#% total Elemental Resistance" &&
        v != null &&
        v >= 25
      ) {
        enable(i, 40);
      } else if (
        f.statRef === "#% total to Chaos Resistance" &&
        qualifiesChaosRes(f)
      ) {
        enable(i, 65);
      } else if (isRarityFilter(f) && v != null && v >= 15) {
        enable(i, 65);
      } else if (
        category === ItemCategory.Boots &&
        f.statRef === "#% increased Movement Speed" &&
        v != null &&
        v >= 20
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        f.statRef === "#% of Armour also applies to Elemental Damage" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 30
      ) {
        enable(i, 95);
      } else if (
        f.statRef === "Gain Deflection Rating equal to #% of Evasion Rating" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 15
      ) {
        enable(i, 90);
      } else if (IMMUNITY_REFS.has(f.statRef)) {
        enable(i, 95);
      } else if (
        f.statRef.startsWith("Grants Skill: ") &&
        f.tag === FilterTag.Explicit
      ) {
        enable(i, 90);
      } else if (
        category === ItemCategory.Gloves &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 2
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        category === ItemCategory.Gloves &&
        f.statRef === ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF &&
        v != null &&
        v >= 12
      ) {
        enable(i, 70);
      } else if (
        category === ItemCategory.Gloves &&
        f.statRef === "Adds # to # Physical Damage to Attacks" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 7
      ) {
        enable(i, 70);
      } else if (
        category === ItemCategory.Gloves &&
        f.statRef === "#% increased Attack Speed" &&
        v != null &&
        v >= 10
      ) {
        enable(i, 75);
      } else if (
        (category === ItemCategory.Gloves ||
          category === ItemCategory.Helmet ||
          category === ItemCategory.Focus) &&
        (f.statRef === "#% increased Critical Damage Bonus" ||
          f.statRef === "#% to Critical Damage Bonus") &&
        v != null &&
        v >= 20
      ) {
        enable(i, 85);
      } else if (
        (category === ItemCategory.Gloves || category === ItemCategory.Helmet) &&
        (f.statRef === "#% increased Critical Hit Chance" ||
          f.statRef === "#% increased Critical Hit Chance for Attacks") &&
        v != null &&
        v >= 18
      ) {
        enable(i, 80);
      } else if (
        category === ItemCategory.Helmet &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 1
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        category === ItemCategory.Focus &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 2
      ) {
        enable(i, 100, { exactMin: true });
      } else if (
        category === ItemCategory.Focus &&
        CASTER_DAMAGE_REFS.has(f.statRef) &&
        v != null &&
        v >= 45
      ) {
        enable(i, 75);
      } else if (
        category === ItemCategory.Focus &&
        f.statRef === "#% increased Cast Speed" &&
        v != null &&
        v >= 14
      ) {
        enable(i, 75);
      } else if (
        category === ItemCategory.Focus &&
        f.statRef === "#% increased Critical Hit Chance for Spells" &&
        v != null &&
        v >= 35
      ) {
        enable(i, 75);
      } else if (
        category === ItemCategory.Focus &&
        isGainExtraDamageRef(f.statRef) &&
        v != null &&
        v >= 10
      ) {
        enable(i, 85);
      }
    }
    enableHighValueFracturedMods(item, stats, priorities, enable);
    return kept;
  }

  return kept;
}

/**
 * Picks up special T1 fractured explicit mods (e.g. "Pinned ... Consumed +1 time",
 * "45% increased Blind Effect", unique blood/desecrated effects) that were not matched
 * by standard stat rules so fractured chase items are not underpriced.
 */
function enableHighValueFracturedMods(
  item: ParsedItem,
  stats: StatFilter[],
  _priorities: number[],
  enable: (
    idx: number,
    prio: number,
    opts?: { exactMin?: boolean; customMin?: number },
  ) => void,
): void {
  if (!item.isFractured) return;
  for (let i = 0; i < stats.length; i++) {
    const f = stats[i];
    if (f.hidden || !f.disabled || f.tag !== FilterTag.Explicit) continue;
    if (LOW_VALUE_FRACTURED_REFS.has(f.statRef)) continue;
    const isT1Fractured = f.sources.some(
      (s) =>
        s.modifier.info.type === ModifierType.Fractured &&
        (s.modifier.info.tier === 1 || f.roll == null),
    );
    if (!isT1Fractured) continue;
    const v = signedRoll(f);
    if (v != null && v <= 0) continue;
    enable(i, 72);
  }
}

function capActiveStats(
  stats: StatFilter[],
  priorities: number[],
  maxCount: number,
): void {
  const activeIndices: number[] = [];
  for (let i = 0; i < stats.length; i++) {
    if (
      !stats[i].disabled &&
      stats[i].tradeId[0] !== "item.has_empty_modifier"
    ) {
      activeIndices.push(i);
    }
  }
  if (activeIndices.length <= maxCount) return;

  activeIndices.sort(
    (a, b) =>
      (priorities[b] ?? 0) - (priorities[a] ?? 0) ||
      (stats[b].roll?.goodness ?? 0.5) - (stats[a].roll?.goodness ?? 0.5),
  );
  for (let k = maxCount; k < activeIndices.length; k++) {
    stats[activeIndices[k]].disabled = true;
  }
}

function hasPositiveNonAugmentSource(sources: StatFilter["sources"]): boolean {
  return sources.some(
    (s) =>
      !INTERNAL_AUGMENT_TYPES.has(s.modifier.info.type) &&
      (s.stat.roll == null || s.stat.roll.value > 0),
  );
}

function isDiscreteExactFilter(f: StatFilter): boolean {
  return (
    isSkillLevelFilter(f) ||
    f.tag === FilterTag.Skill ||
    f.statRef === "#% to Quality of all Skills" ||
    f.statRef === "Has # Charm Slot" ||
    f.statRef === "Bow Attacks fire # additional Arrows" ||
    (f.statRef === "#% increased Movement Speed" &&
      (f.roll?.value ?? 0) >= 20)
  );
}

function isGainExtraDamageRef(ref: string): boolean {
  return ref.startsWith("Gain #% of Damage as Extra ");
}

function formatStatLabels(filters: StatFilter[]): string[] {
  return filters.map((f) => {
    const label = f.text.replace(/\n/g, " ").trim();
    if (f.roll && typeof f.roll.min === "number") {
      if (label.includes("#")) {
        return label.replace("#", `${f.roll.min}+`);
      }
      return `${label}: ${f.roll.min}+`;
    }
    return label;
  });
}

function signedRoll(f: StatFilter): number | null {
  if (!f.roll) return null;
  return f.roll.isNegated ? -f.roll.value : f.roll.value;
}

function qualifiesChaosRes(f: StatFilter): boolean {
  const total = signedRoll(f);
  if (total == null || total <= 0) return false;
  if (total >= 13) return true;
  const explicitSum = f.sources.reduce((sum, src) => {
    if (!EXPLICIT_MOD_TYPES.has(src.modifier.info.type)) return sum;
    return sum + (src.contributes?.value ?? 0);
  }, 0);
  return explicitSum >= 9;
}

function isRarityFilter(f: StatFilter): boolean {
  return (
    f.statRef === "#% increased Rarity of Items found" &&
    (f.tag === FilterTag.Explicit ||
      f.tag === FilterTag.Implicit ||
      f.tag === FilterTag.Enchant ||
      f.tag === FilterTag.Corrupted ||
      f.tag === FilterTag.Fractured ||
      f.tag === FilterTag.Desecrated)
  );
}

function isSpiritFilter(f: StatFilter): boolean {
  return (
    f.statRef === "# to Spirit" &&
    (f.tag === FilterTag.Explicit ||
      f.tag === FilterTag.Enchant ||
      f.tag === FilterTag.Corrupted ||
      f.tag === FilterTag.Fractured ||
      f.tag === FilterTag.Desecrated)
  );
}

function isSkillLevelFilter(f: StatFilter): boolean {
  return (
    f.statRef.startsWith("# to Level of all ") &&
    f.statRef.endsWith(" Skills") &&
    (f.tag === FilterTag.Explicit ||
      f.tag === FilterTag.Enchant ||
      f.tag === FilterTag.Corrupted ||
      f.tag === FilterTag.Fractured ||
      f.tag === FilterTag.Desecrated)
  );
}

function cloneFilters(filters: ItemFilters): ItemFilters {
  return {
    ...filters,
    searchExact: { ...filters.searchExact },
    searchRelaxed: filters.searchRelaxed
      ? { ...filters.searchRelaxed }
      : undefined,
    trade: { ...filters.trade },
  };
}

function cloneStats(stats: StatFilter[]): StatFilter[] {
  return stats.map((f) => ({
    ...f,
    roll: f.roll
      ? {
          ...f.roll,
          default: { ...f.roll.default },
          bounds: f.roll.bounds ? { ...f.roll.bounds } : undefined,
        }
      : undefined,
    option: f.option ? { ...f.option } : undefined,
  }));
}
