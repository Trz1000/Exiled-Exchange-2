import { beforeEach, describe, expect, it } from "vitest";
import { init } from "@/assets/data";
import { ItemRarity, parseClipboard } from "@/parser";
import { createFilters } from "@/web/price-check/filters/create-item-filters";
import { initUiModFilters } from "@/web/price-check/filters/create-stat-filters";
import { FilterTag, INTERNAL_TRADE_IDS } from "@/web/price-check/filters/interfaces";
import { createTradeRequest } from "@/web/price-check/trade/pathofexile-trade";
import { createTestCreateOptions } from "@specs/helper";
import { setupTests } from "@specs/vitest.setup";

const RUNEMASTERED_PDPS_MJOLNER = `Item Class: One Hand Maces
Rarity: Unique
Mjölner
Runemastered Torment Club
--------
Quality: +20% (augmented)
Physical Damage: 245-413 (augmented)
Critical Hit Chance: 5.00%
Attacks per Second: 1.77 (augmented)
--------
Requires: Level 67, 175 Str, 175 Int
--------
Sockets: S
--------
Item Level: 82
--------
{ Unique Modifier — Damage, Physical, Attack }
278(250-350)% increased Physical Damage
{ Unique Modifier — Attack, Speed }
17(10-20)% increased Attack Speed
{ Unique Modifier — Caster, Elemental, Lightning, Gem }
+3(2-4) to Level of all Lightning Skills`;

const RUNEMASTERED_ELE_MJOLNER = `Item Class: One Hand Maces
Rarity: Unique
Mjölner
Runemastered Torment Club
--------
Quality: +20% (augmented)
Lightning Damage: 85-403
Critical Hit Chance: 5.00%
Attacks per Second: 1.73 (augmented)
--------
Requires: Level 67, 175 Str, 175 Int
--------
Sockets: S
--------
Item Level: 82
--------
{ Implicit Modifier — Elemental, Lightning, Damage }
49(40-60)% increased Lightning Damage
--------
{ Unique Modifier — Damage, Physical, Attack }
298(250-350)% increased Physical Damage
--------
Corrupted`;

const STANDARD_MJOLNER = `Item Class: One Hand Maces
Rarity: Unique
Mjölner
Torment Club
--------
Quality: +20% (augmented)
Physical Damage: 220-380 (augmented)
Critical Hit Chance: 5.00%
Attacks per Second: 1.65 (augmented)
--------
Requires: Level 67, 175 Str, 175 Int
--------
Item Level: 82
--------
{ Unique Modifier — Damage, Physical, Attack }
260(250-350)% increased Physical Damage
{ Unique Modifier — Attack, Speed }
14(10-20)% increased Attack Speed
{ Unique Modifier — Caster, Elemental, Lightning, Gem }
+3(2-4) to Level of all Lightning Skills`;

const RUNEMASTERED_ATZIRIS_DISDAIN = `Item Class: Helmets
Rarity: Unique
Atziri's Disdain
Runemastered Gold Circlet
--------
Energy Shield: 16
Runic Ward: 196
--------
Requires: Level 65, 92 Int
--------
Item Level: 81
--------
{ Unique Modifier — Life, Defences }
Gain 26(25-30)% of maximum Life as Extra maximum Energy Shield
{ Unique Modifier — Defences }
14(10-15)% of Damage taken bypasses Energy Shield`;

const STANDARD_ETERNAL_SPARK = `Item Class: Foci
Rarity: Unique
The Eternal Spark
Crystal Focus
--------
Energy Shield: 44 (augmented)
--------
Requires: Level 26, 43 (augmented) Int
--------
Item Level: 81
--------
{ Unique Modifier — Defences }
56(50-70)% increased Energy Shield
{ Unique Modifier — Elemental, Lightning, Resistance }
+26(20-30)% to Lightning Resistance`;

const RARE_RUNEFORGED_ARMOUR = `Item Class: Body Armours
Rarity: Rare
Doom Shell
Runeforged Fur Plate
--------
Armour: 275
--------
Requires: Level 40, 80 Str
--------
Item Level: 75
--------
{ Prefix Modifier "Resplendent" (Tier: 1) — Life }
+85(80-99) to maximum Life`;

const RARE_FIRE_WEAPON = `Item Class: One Hand Maces
Rarity: Rare
Grim Crusher
Torment Club
--------
Physical Damage: 50-100
Fire Damage: 20-40 (augmented)
Critical Hit Chance: 5.00%
Attacks per Second: 1.40
--------
Requires: Level 67, 150 Str
--------
Item Level: 80
--------
{ Prefix Modifier "Incinerating" (Tier: 1) — Damage, Elemental, Fire, Attack }
Adds 20(18-22) to 40(36-44) Fire Damage`;

const RUNEFORGED_BLADES_GEM = `Item Class: Support Skill Gems
Rarity: Gem
Runeforged Blades
--------
Support
Level: 1
--------
Requires: Level 1`;

const MUTATED_THE_COVENANT = `Item Class: Body Armours
Rarity: Unique
The Covenant
Altar Robe
--------
Quality: +20% (augmented)
Energy Shield: 247 (augmented)
--------
Requires: Level 49, 108 Int
--------
Item Level: 75
--------
{ Unique Modifier — Defences }
117(100-150)% increased Energy Shield
{ Unique Modifier — Life }
+115(100-120) to maximum Life
{ Vaal Unique Modifier — Life }
Regenerate 2.07(2-3)% of maximum Life per second
--------
Corrupted`;

const MUTATED_SAITHAS_SPEAR = `Item Class: Spears
Rarity: Unique
Saitha's Spear
Barbed Spear
--------
Quality: +20% (augmented)
Physical Damage: 50-79 (augmented)
Fire Damage: 38-53 (augmented)
Critical Hit Chance: 6.00%
Attacks per Second: 1.50
--------
Requires: Level 45, 76 Dex
--------
Item Level: 75
--------
{ Unique Modifier — Damage, Physical, Attack }
Adds 22(18-24) to 28(25-32) Physical Damage
{ Unique Modifier — Damage, Elemental, Fire, Attack }
Adds 38(30-40) to 53(45-60) Fire Damage
{ Vaal Unique Modifier }
49(40-50)% chance to inflict Exposure on Hit
--------
Corrupted`;

describe("Runeforged/Runemastered and Unique property filters", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("parses and builds filters for high-pDPS Runemastered Mjölner", () => {
    const item = parseClipboard(RUNEMASTERED_PDPS_MJOLNER)._unsafeUnwrap();
    expect(item.runeforged).toBe("Runemastered");
    expect(item.weaponPHYSICAL).toBe(329);
    expect(item.weaponAS).toBe(1.77);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    expect(itemFilters.runeforged).toEqual({
      tier: "Runemastered",
      disabled: false,
    });

    const statFilters = initUiModFilters(item, opts);
    const pdps = statFilters.find((f) => f.tradeId[0] === "item.physical_dps");
    const aps = statFilters.find((f) => f.tradeId[0] === "item.aps");
    const crit = statFilters.find((f) => f.tradeId[0] === "item.crit");

    expect(pdps).toBeDefined();
    expect(pdps!.disabled).toBe(true);
    expect(pdps!.hidden).toBeUndefined();
    expect(pdps!.roll?.value).toBe(582);
    expect(pdps!.roll?.min).toBe(523);
    expect(pdps!.roll?.default).toEqual({ min: 523, max: 641 });
    expect(pdps!.roll?.bounds).toBeUndefined();

    expect(aps).toBeDefined();
    expect(aps!.disabled).toBe(true);
    expect(crit).toBeDefined();
    expect(crit!.disabled).toBe(true);

    // Explicit unique mods must stay alongside weapon properties
    expect(
      statFilters.some((f) => f.statRef === "#% increased Physical Damage"),
    ).toBe(true);
    expect(
      statFilters.some((f) => f.statRef === "#% increased Attack Speed"),
    ).toBe(true);
    expect(
      statFilters.some(
        (f) => f.statRef === "# to Level of all Lightning Skills",
      ),
    ).toBe(true);

    // Base type is sent while runeforged is enabled, omitted when disabled
    pdps!.disabled = false;
    const reqWithBase = createTradeRequest(itemFilters, statFilters, item);
    expect(reqWithBase.query.type).toBe("Runemastered Torment Club");
    expect(reqWithBase.query.filters.equipment_filters?.filters.pdps).toEqual({
      min: 523,
    });

    itemFilters.runeforged!.disabled = true;
    const reqWithoutBase = createTradeRequest(itemFilters, statFilters, item);
    expect(reqWithoutBase.query.type).toBeUndefined();
  });

  it("parses and builds filters for elemental lightning Runemastered Mjölner", () => {
    const item = parseClipboard(RUNEMASTERED_ELE_MJOLNER)._unsafeUnwrap();
    expect(item.runeforged).toBe("Runemastered");
    expect(item.weaponPHYSICAL).toBeUndefined();
    expect(item.weaponELEMENTAL).toBe(244);
    expect(item.weaponLIGHTNING).toBe(244);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    const statFilters = initUiModFilters(item, opts);

    const tdps = statFilters.find((f) => f.tradeId[0] === "item.total_dps");
    const edps = statFilters.find((f) => f.tradeId[0] === "item.elemental_dps");

    expect(tdps).toBeDefined();
    expect(tdps!.disabled).toBe(true);
    expect(tdps!.hidden).toBeUndefined();

    expect(edps).toBeDefined();
    expect(edps!.disabled).toBe(true);
    expect(edps!.hidden).toBeUndefined();
    expect(edps!.roll?.value).toBe(422);
    expect(edps!.roll?.min).toBe(379);
    expect(edps!.roll?.bounds).toBeUndefined();
    expect(
      edps!.additionalInfo?.elementalInfo?.[INTERNAL_TRADE_IDS[15]],
    ).toBeDefined();
    expect(
      edps!.additionalInfo?.elementalInfo?.[INTERNAL_TRADE_IDS[15]].bounds,
    ).toBeUndefined();

    edps!.disabled = false;
    const req = createTradeRequest(itemFilters, statFilters, item);
    expect(req.query.filters.equipment_filters?.filters.edps).toEqual({
      min: 379,
    });
  });

  it("keeps weapon properties unchecked and preserves mods on standard non-Runemastered Mjölner", () => {
    const item = parseClipboard(STANDARD_MJOLNER)._unsafeUnwrap();
    expect(item.runeforged).toBeUndefined();

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    expect(itemFilters.runeforged).toBeUndefined();

    const statFilters = initUiModFilters(item, opts);
    const pdps = statFilters.find((f) => f.tradeId[0] === "item.physical_dps");
    const aps = statFilters.find((f) => f.tradeId[0] === "item.aps");
    const crit = statFilters.find((f) => f.tradeId[0] === "item.crit");

    expect(pdps?.disabled).toBe(true);
    expect(pdps?.hidden).toBeUndefined();
    expect(aps?.disabled).toBe(true);
    expect(crit?.disabled).toBe(true);
    expect(
      statFilters.some((f) => f.statRef === "#% increased Physical Damage"),
    ).toBe(true);
    expect(
      statFilters.some(
        (f) => f.statRef === "# to Level of all Lightning Skills",
      ),
    ).toBe(true);
  });

  it("parses Runemastered Unique armour defences with Q20 scaling and ward filter", () => {
    const item = parseClipboard(RUNEMASTERED_ATZIRIS_DISDAIN)._unsafeUnwrap();
    expect(item.runeforged).toBe("Runemastered");
    expect(item.armourES).toBe(16);
    expect(item.armourRW).toBe(196);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    expect(itemFilters.runeforged).toEqual({
      tier: "Runemastered",
      disabled: false,
    });

    const statFilters = initUiModFilters(item, opts);
    const es = statFilters.find((f) => f.tradeId[0] === "item.energy_shield");
    const ward = statFilters.find((f) => f.tradeId[0] === "item.runic_ward");

    expect(es).toBeDefined();
    expect(es!.disabled).toBe(true);
    expect(es!.hidden).toBeUndefined();
    expect(es!.roll?.value).toBe(19);

    expect(ward).toBeDefined();
    expect(ward!.disabled).toBe(true);
    expect(ward!.hidden).toBeUndefined();
    expect(ward!.roll?.value).toBe(235);

    expect(
      statFilters.some(
        (f) =>
          f.statRef ===
          "Gain #% of maximum Life as Extra maximum Energy Shield",
      ),
    ).toBe(true);

    ward!.disabled = false;
    const req = createTradeRequest(itemFilters, statFilters, item);
    expect(req.query.filters.equipment_filters?.filters.ward).toEqual({
      min: ward!.roll!.min,
    });
  });

  it("clears armour stats and emits no armour property filters for non-Runeforged Unique armour", () => {
    const item = parseClipboard(STANDARD_ETERNAL_SPARK)._unsafeUnwrap();
    expect(item.runeforged).toBeUndefined();
    expect(item.isMutated).toBeUndefined();
    expect(item.armourES).toBeUndefined();

    const opts = createTestCreateOptions();
    expect(createFilters(item, opts).mutated).toBeUndefined();
    const statFilters = initUiModFilters(item, opts);
    expect(
      statFilters.some((f) => f.tradeId[0] === "item.energy_shield"),
    ).toBe(false);
  });

  it("parses and builds filters for Mutated / Cultivated Unique armour", () => {
    const item = parseClipboard(MUTATED_THE_COVENANT)._unsafeUnwrap();
    expect(item.isMutated).toBe(true);
    expect(item.armourES).toBe(247);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    expect(itemFilters.mutated).toEqual({ disabled: false });

    const statFilters = initUiModFilters(item, opts);
    const es = statFilters.find((f) => f.tradeId[0] === "item.energy_shield");
    expect(es).toBeDefined();
    expect(es!.disabled).toBe(true);
    expect(es!.hidden).toBeUndefined();
    expect(es!.roll?.value).toBe(247);
    expect(es!.roll?.min).toBe(222);
    expect(es!.roll?.bounds).toBeUndefined();

    expect(
      statFilters.some((f) => f.statRef === "#% increased Energy Shield"),
    ).toBe(true);
    expect(statFilters.some((f) => f.statRef === "# to maximum Life")).toBe(
      true,
    );

    const mutatedMod = statFilters.find(
      (f) => f.statRef === "Regenerate #% of maximum Life per second",
    );
    expect(mutatedMod).toBeDefined();
    expect(mutatedMod!.tag).toBe(FilterTag.Mutated);

    es!.disabled = false;
    const reqDefault = createTradeRequest(itemFilters, statFilters, item);
    expect(reqDefault.query.filters.misc_filters?.filters.mutated?.option).toBe(
      "true",
    );
    expect(reqDefault.query.filters.equipment_filters?.filters.es?.min).toBe(
      222,
    );

    itemFilters.mutated!.disabled = true;
    const reqWithoutMutated = createTradeRequest(itemFilters, statFilters, item);
    expect(
      reqWithoutMutated.query.filters.misc_filters?.filters.mutated,
    ).toBeUndefined();
  });

  it("parses and builds filters for Mutated / Cultivated Unique weapon", () => {
    const item = parseClipboard(MUTATED_SAITHAS_SPEAR)._unsafeUnwrap();
    expect(item.isMutated).toBe(true);
    expect(item.weaponPHYSICAL).toBe(64.5);
    expect(item.weaponFIRE).toBe(45.5);
    expect(item.weaponELEMENTAL).toBe(45.5);

    const opts = createTestCreateOptions();
    const itemFilters = createFilters(item, opts);
    expect(itemFilters.mutated).toEqual({ disabled: false });

    const statFilters = initUiModFilters(item, opts);
    for (const id of [
      "item.total_dps",
      "item.physical_dps",
      "item.elemental_dps",
      "item.aps",
      "item.crit",
    ]) {
      const filter = statFilters.find((f) => f.tradeId[0] === id);
      expect(filter, `missing filter ${id}`).toBeDefined();
      expect(filter!.disabled).toBe(true);
      expect(filter!.hidden).toBeUndefined();
    }

    const edps = statFilters.find((f) => f.tradeId[0] === "item.elemental_dps");
    expect(
      edps!.additionalInfo?.elementalInfo?.[INTERNAL_TRADE_IDS[13]],
    ).toBeDefined();

    const req = createTradeRequest(itemFilters, statFilters, item);
    expect(req.query.filters.misc_filters?.filters.mutated?.option).toBe(
      "true",
    );
  });

  it("handles non-Unique Runeforged armour and avoids double-counting Fire Damage", () => {
    const armour = parseClipboard(RARE_RUNEFORGED_ARMOUR)._unsafeUnwrap();
    expect(armour.runeforged).toBe("Runeforged");
    expect(armour.rarity).toBe(ItemRarity.Rare);

    const relaxedFilters = createFilters(armour, createTestCreateOptions());
    expect(relaxedFilters.runeforged).toEqual({
      tier: "Runeforged",
      disabled: true,
    });

    const exactFilters = createFilters(armour, {
      ...createTestCreateOptions(),
      exact: true,
    });
    expect(exactFilters.runeforged).toEqual({
      tier: "Runeforged",
      disabled: false,
    });

    const fireWeapon = parseClipboard(RARE_FIRE_WEAPON)._unsafeUnwrap();
    expect(fireWeapon.weaponFIRE).toBe(30);
    expect(fireWeapon.weaponELEMENTAL).toBe(30);
  });

  it("does not flag Gems carrying the runeforged tag", () => {
    const gem = parseClipboard(RUNEFORGED_BLADES_GEM)._unsafeUnwrap();
    expect(gem.info.namespace).toBe("GEM");
    expect(gem.runeforged).toBeUndefined();
  });

  it("scales Q0 modifiable Unique weapons to Q20 but leaves Corrupted Q0 weapons unscaled", () => {
    const uncorruptedQ0 = parseClipboard(
      STANDARD_MJOLNER.replace("Quality: +20% (augmented)\n", ""),
    )._unsafeUnwrap();
    const corruptedQ0 = parseClipboard(
      `${STANDARD_MJOLNER.replace("Quality: +20% (augmented)\n", "")}\n--------\nCorrupted`,
    )._unsafeUnwrap();

    const opts = createTestCreateOptions();
    const uncorruptedPdps = initUiModFilters(uncorruptedQ0, opts).find(
      (f) => f.tradeId[0] === "item.physical_dps",
    );
    const corruptedPdps = initUiModFilters(corruptedQ0, opts).find(
      (f) => f.tradeId[0] === "item.physical_dps",
    );

    // 300 * 1.65 = 495 unscaled; * 1.2 = 594 at Q20
    expect(corruptedPdps?.roll?.value).toBe(495);
    expect(uncorruptedPdps?.roll?.value).toBe(594);
  });
});
