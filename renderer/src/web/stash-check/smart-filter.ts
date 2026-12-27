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
import { EXPLICIT_MOD_TYPES } from "@/parser/modifiers";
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
}

export interface SmartFilterOptions {
  league: string;
  listingType: "securable" | "any" | "online" | "available" | "onlineleague";
  minPriceThresholdChaos: number;
  findPrice?: PriceLookupFn;
  rates?: ExchangeRates;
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
  ItemCategory.Jewel,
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

const TWO_HAND_MARTIAL = new Set<ItemCategory>([
  ItemCategory.Bow,
  ItemCategory.Crossbow,
  ...WEAPON_TWO_HANDED_MELEE,
]);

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
    WEAPON.has(category)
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
        keptStatLabels: [`Area Level: ${item.areaLevel ?? 0}+`, `${pts} Ascendancy pts`],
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
    let active = stats.filter((f) => !f.disabled);
    if (active.length === 0) {
      const coinTags = new Set<FilterTag>([
        FilterTag.Implicit,
        FilterTag.Explicit,
        FilterTag.Enchant,
      ]);
      const candidates = stats.filter(
        (f) => !f.hidden && coinTags.has(f.tag),
      );
      for (const f of candidates.slice(0, 4)) {
        f.disabled = false;
      }
      active = stats.filter((f) => !f.disabled);
    }
    const labels = formatStatLabels(active);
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
      keptStatLabels: labels,
      filters,
      stats,
    };
  }

  if (!item.category || SKIP_CATEGORIES.has(item.category)) {
    const isJewel =
      item.category === ItemCategory.Jewel ||
      item.category === ItemCategory.AbyssJewel ||
      item.category === ItemCategory.ClusterJewel;
    return {
      kind: "skip",
      reason: isJewel ? "Jewels disabled" : "Skipped non-gear item",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
    };
  }

  // Unique items: instant poe.ninja lookup (0 API calls); trade search only if unindexed or mutated
  if (item.rarity === ItemRarity.Unique) {
    if (!item.isMutated && opts.findPrice) {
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

    const filters = createFilters(item, {
      league: opts.league,
      currency: null,
      listingType: opts.listingType,
      collapseListings: "api",
      activateStockFilter: false,
      exact: false,
      useEn: true,
    });
    return {
      kind: "trade-search",
      reason: item.isMutated ? "Mutated unique" : "Unindexed unique",
      isRareBase: false,
      isSpecialBase: false,
      openMods: 0,
      keptStatCount: 0,
      keptStatLabels: [],
      filters,
      stats: [],
    };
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

  // Identified Rare item: run category smart filter + small-stat trimming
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

  // Start clean: disable every stat filter, then opt in only meaningful category stats
  for (const f of stats) {
    f.disabled = true;
  }

  const keptStats = selectSmartStatsForCategory(item, stats);

  // Extract open modifier count from initUiModFilters's empty-mod pseudo filter
  let openMods = 0;
  const emptyModFilter = stats.find(
    (f) => f.tradeId[0] === "item.has_empty_modifier",
  );
  if (
    itemIsModifiable(item) &&
    item.rarity === ItemRarity.Rare &&
    emptyModFilter?.additionalInfo?.emptyModifierInfo
  ) {
    openMods =
      emptyModFilter.additionalInfo.emptyModifierInfo[
        ItemHasEmptyModifier.Any
      ] ?? 0;

    const shouldRequireEmptyMod =
      (openMods >= 2 && keptStats >= 2) || (openMods === 1 && keptStats >= 3);
    if (shouldRequireEmptyMod && emptyModFilter.roll) {
      const targetMin = Math.min(openMods, 2);
      emptyModFilter.option = { value: ItemHasEmptyModifier.Any };
      emptyModFilter.roll.min = targetMin;
      emptyModFilter.roll.max = undefined;
      emptyModFilter.disabled = false;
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

  const keptStatLabels = formatStatLabels(stats.filter((f) => !f.disabled));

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
  };
}

function selectSmartStatsForCategory(
  item: ParsedItem,
  stats: StatFilter[],
): number {
  const category = item.category!;
  let kept = 0;

  const enable = (f: StatFilter) => {
    if (!f.disabled) return;
    f.disabled = false;
    kept++;
  };

  if (ACCESSORY_OR_QUIVER.has(category)) {
    for (const f of stats) {
      if (f.hidden) continue;
      const v = signedRoll(f);
      if (f.statRef === "#% total Elemental Resistance" && v != null && v >= 25) {
        enable(f);
      } else if (f.statRef === "#% total to Chaos Resistance" && qualifiesChaosRes(f)) {
        enable(f);
      } else if (f.statRef === "+# total to Attributes" && v != null && v >= 18) {
        enable(f);
      } else if (f.statRef === ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF && v != null && v >= 12) {
        enable(f);
      } else if (
        f.statRef === "Adds # to # Physical Damage to Attacks" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 7
      ) {
        enable(f);
      } else if (isRarityFilter(f) && v != null && v >= 15) {
        enable(f);
      } else if (f.statRef === "+# total maximum Life" && v != null && v >= 60) {
        enable(f);
      } else if (isSpiritFilter(f) && v != null && v >= 25) {
        enable(f);
      } else if (
        category === ItemCategory.Amulet &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 1
      ) {
        enable(f);
      } else if (
        category === ItemCategory.Amulet &&
        f.tag === FilterTag.Skill &&
        f.roll
      ) {
        f.roll.min = f.roll.value;
        f.roll.max = undefined;
        enable(f);
      } else if (
        category === ItemCategory.Belt &&
        f.statRef === "Has # Charm Slot" &&
        v != null &&
        v >= 2
      ) {
        enable(f);
      }
    }
    return kept;
  }

  if (WEAPON.has(category)) {
    if (MARTIAL_WEAPON.has(category)) {
      const dpsFloor = TWO_HAND_MARTIAL.has(category) ? 240 : 150;
      const totalDpsFilter = stats.find((f) => f.tradeId[0] === "item.total_dps");
      const pdpsFilter = stats.find((f) => f.tradeId[0] === "item.physical_dps");
      const edpsFilter = stats.find((f) => f.tradeId[0] === "item.elemental_dps");
      const pdpsVal = pdpsFilter?.roll?.value ?? 0;
      const edpsVal = edpsFilter?.roll?.value ?? 0;
      const effectiveTotalDps =
        totalDpsFilter?.roll?.value ?? pdpsVal + edpsVal;

      if (effectiveTotalDps >= dpsFloor) {
        if (totalDpsFilter && totalDpsFilter.sources.length > 0) {
          enable(totalDpsFilter);
        }
        if (
          pdpsFilter &&
          pdpsFilter.sources.length > 0 &&
          !pdpsFilter.hidden &&
          pdpsVal / effectiveTotalDps >= 0.67
        ) {
          enable(pdpsFilter);
        }
        if (
          edpsFilter &&
          edpsFilter.sources.length > 0 &&
          !edpsFilter.hidden &&
          edpsVal / effectiveTotalDps >= 0.15
        ) {
          enable(edpsFilter);
        }
      }

      for (const f of stats) {
        if (f.hidden) continue;
        const v = signedRoll(f);
        if (isSkillLevelFilter(f) && v != null && v >= 3) {
          enable(f);
        }
      }
      return kept;
    }

    if (CASTER_WEAPON_CATEGORIES.has(category)) {
      for (const f of stats) {
        if (f.hidden) continue;
        const v = signedRoll(f);
        if (
          (f.tradeId[0] === "item.spirit" || isSpiritFilter(f)) &&
          v != null &&
          v >= 25
        ) {
          enable(f);
        } else if (isSkillLevelFilter(f) && v != null && v >= 2) {
          enable(f);
        } else if (CASTER_DAMAGE_REFS.has(f.statRef) && v != null && v >= 50) {
          enable(f);
        } else if (
          f.statRef === "#% increased Cast Speed" &&
          v != null &&
          v >= 15
        ) {
          enable(f);
        } else if (
          (f.statRef === "+# total maximum Mana" ||
            f.statRef === "# to maximum Mana") &&
          v != null &&
          v >= 80
        ) {
          enable(f);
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

    for (const f of stats) {
      if (f.hidden) continue;
      const v = signedRoll(f);
      const id = f.tradeId[0];

      if (id === "item.armour" && f.sources.length > 0 && v != null && v >= arFloor) {
        enable(f);
      } else if (
        id === "item.evasion_rating" &&
        f.sources.length > 0 &&
        v != null &&
        v >= evFloor
      ) {
        enable(f);
      } else if (
        id === "item.energy_shield" &&
        f.sources.length > 0 &&
        v != null &&
        v >= esFloor
      ) {
        enable(f);
      } else if (
        id === "item.runic_ward" &&
        f.sources.length > 0 &&
        v != null &&
        v >= wardFloor
      ) {
        enable(f);
      } else if (f.statRef === "+# total maximum Life" && v != null && v >= lifeFloor) {
        enable(f);
      } else if (isSpiritFilter(f) && v != null && v >= 25) {
        enable(f);
      } else if (f.statRef === "+# total to Attributes" && v != null && v >= 18) {
        enable(f);
      } else if (f.statRef === "#% total Elemental Resistance" && v != null && v >= 25) {
        enable(f);
      } else if (f.statRef === "#% total to Chaos Resistance" && qualifiesChaosRes(f)) {
        enable(f);
      } else if (isRarityFilter(f) && v != null && v >= 15) {
        enable(f);
      } else if (
        category === ItemCategory.Boots &&
        f.statRef === "#% increased Movement Speed" &&
        v != null &&
        v >= 20
      ) {
        enable(f);
      } else if (
        category === ItemCategory.Gloves &&
        f.statRef === ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF &&
        v != null &&
        v >= 12
      ) {
        enable(f);
      } else if (
        category === ItemCategory.Gloves &&
        f.statRef === "Adds # to # Physical Damage to Attacks" &&
        f.tag === FilterTag.Explicit &&
        v != null &&
        v >= 7
      ) {
        enable(f);
      } else if (
        category === ItemCategory.Focus &&
        isSkillLevelFilter(f) &&
        v != null &&
        v >= 2
      ) {
        enable(f);
      }
    }
    return kept;
  }

  return kept;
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
