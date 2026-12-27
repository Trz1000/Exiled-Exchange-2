import { beforeEach, describe, expect, it } from "vitest";
import { init } from "@/assets/data";
import { parseClipboard } from "@/parser";
import { RAVEN_TOUCHED_STAT_REF } from "@/parser/Parser";
import { hasCraftingValue } from "@/web/price-check/filters/common";
import { createFilters } from "@/web/price-check/filters/create-item-filters";
import {
  createExactStatFilters,
  initUiModFilters,
} from "@/web/price-check/filters/create-stat-filters";
import { FilterTag } from "@/web/price-check/filters/interfaces";
import { createTradeRequest } from "@/web/price-check/trade/pathofexile-trade";
import { createTestCreateOptions } from "@specs/helper";
import { setupTests } from "@specs/vitest.setup";

const HORRORS_FLIGHT_RAVEN_TOUCHED = `Item Class: Gloves
Rarity: Unique
Horror's Flight
Engraved Bracers
--------
Quality: +20% (augmented)
Evasion Rating: 667 (augmented)
--------
Requires: Level 65, 76 Dex
--------
Sockets: S 
--------
Item Level: 84
--------
{ Enhancement }
Allocates Hunker Down
--------
8% increased Attack Speed (rune)
--------
Grants Skill: Level 19 Crushing Fear
--------
{ Unique Modifier — Evasion }
300(200-300)% increased Evasion Rating
{ Unique Modifier — Attack, Speed }
15(7-17)% increased Attack Speed
{ Unique Modifier — Attribute }
+18(13-23) to Dexterity
{ Unique Modifier — Damage, Chaos, Attack }
Adds 20(19-23) to 33(31-37) Chaos Damage to Attacks
{ Unique Modifier }
Gain 1 Fear Incarnate when you Cull a target — Unscalable Value
{ Unique Modifier }
Raven-Touched — Unscalable Value
--------
If fear doesn't kill you, I will.`;

const HORRORS_FLIGHT_BASE = HORRORS_FLIGHT_RAVEN_TOUCHED.replace(
  "{ Unique Modifier }\nRaven-Touched — Unscalable Value\n",
  "",
);

function buildTheAuspex(baseType: string) {
  return `Item Class: Body Armours
Rarity: Unique
The Auspex
${baseType}
--------
Quality: +20% (augmented)
Evasion Rating: 1020 (augmented)
--------
Requires: Level 65, 110 Dex
--------
Item Level: 84
--------
{ Unique Modifier — Evasion }
150(100-180)% increased Evasion Rating
{ Unique Modifier — Attribute }
+20(15-25) to Dexterity
{ Unique Modifier — Elemental, Cold, Resistance }
+25(20-35)% to Cold Resistance
{ Unique Modifier — Life }
+80(60-100) to maximum Life
{ Unique Modifier }
100% increased Attribute Requirements
{ Unique Modifier }
Raven-Touched — Unscalable Value`;
}

const UNIQUE_HELMET_RAVEN_TOUCHED = `Item Class: Helmets
Rarity: Unique
Atziri's Disdain
Gold Circlet
--------
Energy Shield: 100
--------
Requires: Level 65, 92 Int
--------
Sockets: S
--------
Item Level: 81
--------
Raven-Touched (rune)
--------
{ Unique Modifier — Life, Defences }
Gain 26(25-30)% of maximum Life as Extra maximum Energy Shield
{ Unique Modifier — Defences }
14(10-15)% of Damage taken bypasses Energy Shield`;

const RARE_HELMET_RAVEN_TOUCHED = `Item Class: Helmets
Rarity: Rare
Dusk Crown
Iron Crown
--------
Armour: 42
Energy Shield: 20
--------
Requires: Level 10, 12 Str, 12 Int
--------
Sockets: S
--------
Item Level: 50
--------
Raven-Touched (rune)
--------
{ Prefix Modifier "Strong" (Tier: 2) — Life }
+80(70-89) to maximum Life
{ Suffix Modifier "of the Volcano" (Tier: 2) — Elemental, Fire, Resistance }
+30(25-35)% to Fire Resistance`;

const NORMAL_HELMET_RAVEN_TOUCHED = `Item Class: Helmets
Rarity: Normal
Iron Crown
--------
Armour: 26
Energy Shield: 13
--------
Requires: Level 10, 12 Str, 12 Int
--------
Sockets: S
--------
Item Level: 50
--------
Raven-Touched (rune)`;

function parseItem(rawText: string) {
  const result = parseClipboard(rawText);
  if (result.isErr()) {
    throw new Error(`Failed to parse item: ${result.error}\n${rawText}`);
  }
  return result.value;
}

describe("Raven-Touched modifier tracking", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("parses, highlights, auto-enables, and submits explicit Raven-Touched on Horror's Flight", () => {
    const item = parseItem(HORRORS_FLIGHT_RAVEN_TOUCHED);
    expect(item.unknownModifiers).toEqual([]);
    expect(item.isRavenTouched).toBe(true);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    const ravenFilter = statFilters.find(
      (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
    );
    expect(ravenFilter).toBeDefined();
    expect(ravenFilter!.tag).toBe(FilterTag.Variant);
    expect(ravenFilter!.hidden).toBeUndefined();
    expect(ravenFilter!.disabled).toBe(false);
    expect(ravenFilter!.tradeId).toEqual(["explicit.stat_3198163869"]);

    const fearFilter = statFilters.find(
      (f) => f.statRef === "Gain 1 Fear Incarnate when you Cull a target",
    );
    expect(fearFilter?.hidden).toBe("filters.hide_const_roll");
    expect(fearFilter?.disabled).toBe(true);

    const anointFilter = statFilters.find(
      (f) => f.statRef === "Allocates #" && f.tag === FilterTag.Enchant,
    );
    expect(anointFilter).toBeDefined();
    expect(anointFilter!.hidden).toBeUndefined();
    expect(anointFilter!.disabled).toBe(true);

    const attackSpeedRune = statFilters.find(
      (f) =>
        f.statRef === "#% increased Attack Speed" &&
        f.tag === FilterTag.Augment,
    );
    expect(attackSpeedRune?.hidden).toBe("filters.hide_const_roll");
    expect(attackSpeedRune?.disabled).toBe(true);

    const req = createTradeRequest(itemFilters, statFilters, item);
    expect(req.query.stats[0].filters).toContainEqual({
      id: "explicit.stat_3198163869",
      value: { min: undefined, max: undefined },
      disabled: false,
    });
  });

  it("omits Raven-Touched flag, filter, and trade query entry on non-Raven-Touched Horror's Flight", () => {
    const item = parseItem(HORRORS_FLIGHT_BASE);
    expect(item.unknownModifiers).toEqual([]);
    expect(item.isRavenTouched).toBeUndefined();

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    expect(
      statFilters.find((f) => f.statRef === RAVEN_TOUCHED_STAT_REF),
    ).toBeUndefined();

    const req = createTradeRequest(itemFilters, statFilters, item);
    const statIds =
      req.query.stats[0]?.filters.map((filter) => filter.id) ?? [];
    expect(statIds).not.toContain("explicit.stat_3198163869");
  });

  it("marks explicit Raven-Touched as enabled Variant on The Auspex and Runemastered The Auspex while hiding fixed mods", () => {
    for (const baseType of ["Exquisite Vest", "Runemastered Exquisite Vest"]) {
      const item = parseItem(buildTheAuspex(baseType));
      expect(item.unknownModifiers).toEqual([]);
      expect(item.isRavenTouched).toBe(true);

      const opts = createTestCreateOptions();
      const statFilters = initUiModFilters(item, opts);

      const ravenFilter = statFilters.find(
        (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
      );
      expect(ravenFilter).toBeDefined();
      expect(ravenFilter!.tag).toBe(FilterTag.Variant);
      expect(ravenFilter!.hidden).toBeUndefined();
      expect(ravenFilter!.disabled).toBe(false);
      expect(ravenFilter!.tradeId).toEqual(["explicit.stat_3198163869"]);

      const attrReqFilter = statFilters.find(
        (f) => f.statRef === "#% increased Attribute Requirements",
      );
      expect(attrReqFilter?.hidden).toBe("filters.hide_const_roll");
      expect(attrReqFilter?.disabled).toBe(true);
    }
  });

  it("keeps socketed Raven-Touched Shard visible and enabled on Unique Helmets", () => {
    const item = parseItem(UNIQUE_HELMET_RAVEN_TOUCHED);
    expect(item.unknownModifiers).toEqual([]);
    expect(item.isRavenTouched).toBe(true);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    const ravenFilter = statFilters.find(
      (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
    );
    expect(ravenFilter).toBeDefined();
    expect(ravenFilter!.tag).toBe(FilterTag.Augment);
    expect(ravenFilter!.hidden).toBeUndefined();
    expect(ravenFilter!.disabled).toBe(false);
    expect(ravenFilter!.tradeId).toEqual(["rune.stat_3198163869"]);

    const req = createTradeRequest(itemFilters, statFilters, item);
    expect(req.query.stats[0].filters).toContainEqual({
      id: "rune.stat_3198163869",
      value: { min: undefined, max: undefined },
      disabled: false,
    });
  });

  it("keeps socketed Raven-Touched Shard visible and enabled on Rare and Normal Helmets, treats them as crafting value, and respects isVeiled", () => {
    const opts = createTestCreateOptions();

    for (const rawText of [
      RARE_HELMET_RAVEN_TOUCHED,
      NORMAL_HELMET_RAVEN_TOUCHED,
    ]) {
      const item = parseItem(rawText);
      expect(item.unknownModifiers).toEqual([]);
      expect(item.isRavenTouched).toBe(true);
      expect(hasCraftingValue(item)).toBeTruthy();

      const uiFilters = initUiModFilters(item, opts);
      const uiRaven = uiFilters.find(
        (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
      );
      expect(uiRaven).toBeDefined();
      expect(uiRaven!.tag).toBe(FilterTag.Augment);
      expect(uiRaven!.hidden).toBeUndefined();
      expect(uiRaven!.disabled).toBe(false);
      expect(uiRaven!.tradeId).toEqual(["rune.stat_3198163869"]);

      const exactFilters = createExactStatFilters(item, item.statsByType, opts);
      const exactRaven = exactFilters.find(
        (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
      );
      expect(exactRaven).toBeDefined();
      expect(exactRaven!.tag).toBe(FilterTag.Augment);
      expect(exactRaven!.hidden).toBeUndefined();
      expect(exactRaven!.disabled).toBe(false);
      expect(exactRaven!.tradeId).toEqual(["rune.stat_3198163869"]);
    }

    const veiledHelmet = parseItem(RARE_HELMET_RAVEN_TOUCHED);
    veiledHelmet.isVeiled = true;
    const veiledUiFilters = initUiModFilters(veiledHelmet, opts);
    const veiledRaven = veiledUiFilters.find(
      (f) => f.statRef === RAVEN_TOUCHED_STAT_REF,
    );
    expect(veiledRaven).toBeDefined();
    expect(veiledRaven!.hidden).toBeUndefined();
    expect(veiledRaven!.disabled).toBe(true);
  });
});
