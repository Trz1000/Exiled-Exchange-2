import { ItemRarity, ParsedItem } from "@/parser";
import { StatFilter, StatFilterRoll } from "./interfaces";
import { percentRoll, roundRoll } from "./util";

export const RUNEFORGED_VARIANT_BASE_FIXED_IMPLICITS: Record<
  string,
  readonly string[]
> = {
  "Runemastered Aberrant Sledge": [],
  "Runemastered Torment Club": [],
  "Runemastered Vampiric Longsword": [
    "Leeches #% of Physical Damage as Life",
  ],
  "Runemastered Spiritbone Crown": [],
  "Runemastered Heavy Belt": [
    "Has # Charm Slot",
    "#% increased Stun Threshold",
  ],
  "Runeforged Shortbow": [],
  "Runemastered Veridical Chain": ["# to maximum Runic Ward"],
  "Runemastered Crucible Tower Shield": [],
  "Runemastered Revered Vestments": ["Immune to Curses"],
  "Runeforged Kalguuran Forgehammer": ["Has 1 Socket"],
  "Runemastered Runic Fork": [],
};

export const RUNEFORGED_ADDED_CONST_IMPLICITS: Record<
  string,
  readonly string[]
> = {
  "Runeforged Pointed Maul": ["Strikes deal Splash Damage"],
  "Runeforged Wrapped Quarterstaff": [
    "#% increased Magnitude of Bleeding you inflict",
  ],
  "Runeforged Long Quarterstaff": [
    "#% increased Melee Strike Range with this weapon",
  ],
  "Runemastered Long Quarterstaff": [
    "#% increased Melee Strike Range with this weapon",
  ],
  "Runemastered Chieftain Cuirass": ["# to Spirit"],
  "Runemastered Assassin Garb": ["#% increased Movement Speed"],
  "Runemastered Rough Greaves": ["#% increased Movement Speed"],
  "Runemastered Iron Greaves": ["#% increased Movement Speed"],
  "Runemastered Bronze Greaves": ["#% increased Movement Speed"],
  "Runemastered Trimmed Greaves": ["#% increased Movement Speed"],
  "Runemastered Laced Boots": ["#% increased Movement Speed"],
  "Runemastered Embossed Boots": ["#% increased Movement Speed"],
  "Runemastered Straw Sandals": ["#% increased Movement Speed"],
  "Runemastered Wrapped Sandals": ["#% increased Movement Speed"],
  "Runemastered Lattice Sandals": ["#% increased Movement Speed"],
  "Runemastered Mail Sabatons": ["#% increased Movement Speed"],
  "Runemastered Braced Sabatons": ["#% increased Movement Speed"],
  "Runemastered Stacked Sabatons": ["#% increased Movement Speed"],
  "Runemastered Secured Leggings": ["#% increased Movement Speed"],
  "Runemastered Threaded Shoes": ["#% increased Movement Speed"],
  "Runemastered Frayed Shoes": ["#% increased Movement Speed"],
};

export function isRuneforgedVariantImplicit(
  item: ParsedItem,
  statRef: string,
): boolean {
  if (item.rarity !== ItemRarity.Unique || !item.runeforged) {
    return false;
  }

  const base = item.info.unique?.base;
  if (base && base in RUNEFORGED_VARIANT_BASE_FIXED_IMPLICITS) {
    return !RUNEFORGED_VARIANT_BASE_FIXED_IMPLICITS[base].includes(statRef);
  }

  if (item.info.unique?.fixedStats != null) {
    return !item.info.unique.fixedStats.includes(statRef);
  }

  return false;
}

export function shouldPreserveRuneforgedImplicit(
  item: ParsedItem,
  statRef: string,
): boolean {
  if (item.rarity !== ItemRarity.Unique || !item.runeforged) {
    return false;
  }

  const base = item.info.unique?.base;
  if (!base) {
    return false;
  }

  return Boolean(RUNEFORGED_ADDED_CONST_IMPLICITS[base]?.includes(statRef));
}

export function shouldKeepArmourProps(item: ParsedItem): boolean {
  return (
    item.rarity !== ItemRarity.Unique ||
    Boolean(item.runeforged) ||
    Boolean(item.isMutated)
  );
}

export function normalizeUniquePropertyRoll(
  roll: StatFilterRoll,
  searchInRange: number,
  inverted = false,
): void {
  const value = roundRoll(roll.value, roll.dp);
  const min = percentRoll(value, -searchInRange, Math.floor, roll.dp);
  const max = percentRoll(value, +searchInRange, Math.ceil, roll.dp);

  roll.value = value;
  roll.default = { min, max };
  roll.bounds = undefined;
  roll.goodness = undefined;
  roll.min = inverted ? undefined : min;
  roll.max = inverted ? max : undefined;
}

export function normalizeUniquePropertyFilter(
  filter: StatFilter,
  searchInRange: number,
  inverted = false,
): void {
  filter.disabled = true;
  filter.hidden = undefined;

  if (filter.roll) {
    normalizeUniquePropertyRoll(filter.roll, searchInRange, inverted);
  }

  if (filter.additionalInfo?.elementalInfo) {
    for (const eleRoll of Object.values(filter.additionalInfo.elementalInfo)) {
      normalizeUniquePropertyRoll(eleRoll, searchInRange, false);
    }
  }
}
