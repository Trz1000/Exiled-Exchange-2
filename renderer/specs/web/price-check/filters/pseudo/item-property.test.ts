import { ParsedItem } from "@/parser/ParsedItem";
import { describe, expect, it } from "vitest";
import { createTestItem, makeCalcStat } from "@specs/helper";
import { ItemCategory, ItemRarity } from "@/parser";
import { ModifierType } from "@/parser/modifiers";
import { filterItemProp } from "@/web/price-check/filters/pseudo/item-property";
import { FiltersCreationContext } from "@/web/price-check/filters/create-stat-filters";
import { StatFilter } from "@/web/price-check/filters/interfaces";
import { setupTests } from "@specs/vitest.setup";
import { init } from "@/assets/data";

describe("Weapon prop tests", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("should do nothing if no weapon stats", () => {
    const item: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.FishingRod,
    };

    const ctx = {
      item,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(ctx);

    expect(ctx.filters).toHaveLength(0);
  });

  it("should do add props if it has them", () => {
    const item: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.FishingRod,
      weaponAS: 1.0,
      weaponCRIT: 4,
      weaponPHYSICAL: 100,
      weaponRELOAD: 100,
      weaponSPIRIT: 100,
    };

    const ctx: FiltersCreationContext = {
      item,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(ctx);

    expect(ctx.filters).toHaveLength(5);
    const filters = ctx.filters.reduce<Record<string, StatFilter>>((d, el) => {
      d[el.tradeId[0]] = el;
      return d;
    }, {});

    expect(filters["item.physical_dps"].roll?.value).toBe(120);
    expect(filters["item.aps"].roll?.value).toBe(1);
    expect(filters["item.crit"].roll?.value).toBe(4);
    expect(filters["item.reload_time"].roll?.value).toBe(100);
    expect(filters["item.spirit"].roll?.value).toBe(100);
  });

  it("should keep 2 sig figs of crit", () => {
    const item: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.FishingRod,
      weaponCRIT: 15.95,
      statsByType: [
        makeCalcStat("#% to Critical Hit Chance", 4.95, {
          roll: { min: 4.41, max: 5 },
          tier: 1,
        }),
      ],
    };

    const ctx: FiltersCreationContext = {
      item,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(ctx);

    expect(ctx.filters).toHaveLength(1);
    expect(ctx.filters[0].roll?.value).toBe(15.95);
  });

  it("should keep dp on attack speed", () => {
    const item: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.FishingRod,
      weaponAS: 1.35,
      statsByType: [
        makeCalcStat("#% increased Attack Speed", 15, {
          roll: { min: 14, max: 16 },
          tier: 2,
        }),
      ],
    };

    const ctx: FiltersCreationContext = {
      item,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(ctx);

    expect(ctx.filters).toHaveLength(1);
    expect(ctx.filters[0].roll?.value).toBe(1.35);
  });

  it("auto-selects physical_dps for pure physical Dagger, Claw, and Talisman", () => {
    for (const category of [
      ItemCategory.Dagger,
      ItemCategory.Claw,
      ItemCategory.Talisman,
    ]) {
      const item: ParsedItem = {
        ...createTestItem(),
        isUnidentified: false,
        category,
        weaponAS: 1.5,
        weaponPHYSICAL: 100,
      };
      const ctx: FiltersCreationContext = {
        item,
        searchInRange: 10,
        filters: [],
        statsByType: [],
      };
      filterItemProp(ctx);
      const pdps = ctx.filters.find((f) => f.tradeId[0] === "item.physical_dps");
      expect(pdps?.disabled).toBe(false);
    }
  });

  it("auto-selects total_dps and elemental_dps on a hybrid Dagger", () => {
    const item: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.Dagger,
      weaponAS: 1.5,
      weaponPHYSICAL: 50,
      weaponELEMENTAL: 80,
      weaponFIRE: 80,
    };
    const ctx: FiltersCreationContext = {
      item,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(ctx);
    const byId = Object.fromEntries(ctx.filters.map((f) => [f.tradeId[0], f]));
    expect(byId["item.total_dps"].disabled).toBe(false);
    expect(byId["item.elemental_dps"].disabled).toBe(false);
    expect(byId["item.physical_dps"].disabled).toBe(true);
  });

  it("auto-selects crit and aps only for martial weapons with positive non-augment rolls", () => {
    const rolled: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.Dagger,
      weaponAS: 1.65,
      weaponCRIT: 11.2,
      weaponPHYSICAL: 90,
      statsByType: [
        makeCalcStat("#% increased Attack Speed", 15, {
          type: ModifierType.Explicit,
        }),
        makeCalcStat("#% to Critical Hit Chance", 4.2, {
          type: ModifierType.Explicit,
        }),
      ],
    };
    const rolledCtx: FiltersCreationContext = {
      item: rolled,
      searchInRange: 10,
      filters: [],
      statsByType: [...rolled.statsByType],
    };
    filterItemProp(rolledCtx);
    const rolledById = Object.fromEntries(
      rolledCtx.filters.map((f) => [f.tradeId[0], f]),
    );
    expect(rolledById["item.aps"].disabled).toBe(false);
    expect(rolledById["item.crit"].disabled).toBe(false);

    const unrolled: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.Dagger,
      weaponAS: 1.5,
      weaponCRIT: 6.5,
      weaponPHYSICAL: 90,
      statsByType: [],
    };
    const unrolledCtx: FiltersCreationContext = {
      item: unrolled,
      searchInRange: 10,
      filters: [],
      statsByType: [],
    };
    filterItemProp(unrolledCtx);
    const unrolledById = Object.fromEntries(
      unrolledCtx.filters.map((f) => [f.tradeId[0], f]),
    );
    expect(unrolledById["item.aps"].disabled).toBe(true);
    expect(unrolledById["item.crit"].disabled).toBe(true);

    const augmentOnly: ParsedItem = {
      ...createTestItem(),
      isUnidentified: false,
      category: ItemCategory.Dagger,
      weaponAS: 1.6,
      weaponCRIT: 7.5,
      weaponPHYSICAL: 90,
      statsByType: [
        makeCalcStat("#% increased Attack Speed", 10, {
          type: ModifierType.Augment,
        }),
        makeCalcStat("#% to Critical Hit Chance", 1, {
          type: ModifierType.AddedAugment,
        }),
      ],
    };
    const augmentCtx: FiltersCreationContext = {
      item: augmentOnly,
      searchInRange: 10,
      filters: [],
      statsByType: [...augmentOnly.statsByType],
    };
    filterItemProp(augmentCtx);
    const augmentById = Object.fromEntries(
      augmentCtx.filters.map((f) => [f.tradeId[0], f]),
    );
    expect(augmentById["item.aps"].disabled).toBe(true);
    expect(augmentById["item.crit"].disabled).toBe(true);

    const uniqueWeapon: ParsedItem = {
      ...rolled,
      rarity: ItemRarity.Unique,
    };
    const uniqueCtx: FiltersCreationContext = {
      item: uniqueWeapon,
      searchInRange: 10,
      filters: [],
      statsByType: [...uniqueWeapon.statsByType],
    };
    filterItemProp(uniqueCtx);
    expect(uniqueCtx.filters.every((f) => f.disabled)).toBe(true);
  });
});
