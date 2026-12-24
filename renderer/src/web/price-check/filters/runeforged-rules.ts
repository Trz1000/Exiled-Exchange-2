import { ItemRarity, ParsedItem } from "@/parser";
import { StatFilter, StatFilterRoll } from "./interfaces";
import { percentRoll, roundRoll } from "./util";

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
