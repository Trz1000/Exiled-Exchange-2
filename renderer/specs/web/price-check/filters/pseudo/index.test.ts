import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupTests } from "@specs/vitest.setup";
import { init, Stat, StatBetter } from "@/assets/data";
import { ModifierType, StatCalculated } from "@/parser/modifiers";
import {
  __testExports,
  ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF,
  filterPseudo,
  ITEM_RARITY_PSEUDO_REF,
  ITEM_RARITY_REF,
} from "@/web/price-check/filters/pseudo";
import { FiltersCreationContext } from "@/web/price-check/filters/create-stat-filters";
import { ItemCategory, ItemRarity, ParsedItem } from "@/parser";
import { FilterTag } from "@/web/price-check/filters/interfaces";

describe("filterPseudoSources", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    setupTests();
    await init("en");
  });

  it("should do nothing if no stats", () => {
    const stats: StatCalculated[] = [];
    const mapFn = vi.fn();
    mapFn.mockImplementation(() => true);
    const result = __testExports.filterPseudoSources(stats, mapFn);

    expect(result).toHaveLength(0);
  });

  it("should do nothing if no stats have any sources", () => {
    const stats: StatCalculated[] = [
      { sources: [] },
      { sources: [] },
      { sources: [], type: ModifierType.Explicit },
    ] as unknown as StatCalculated[];
    const mapFn = vi.fn();
    mapFn.mockImplementation(() => true);
    const result = __testExports.filterPseudoSources(stats, mapFn);

    expect(result).toHaveLength(0);
  });

  it("should add all, for each source if all return true", () => {
    const stats: StatCalculated[] = [
      { sources: [{}] },
      { sources: [{}] },
      { sources: [{}, {}] },
    ] as unknown as StatCalculated[];
    const mapFn = vi.fn();
    mapFn.mockImplementation(() => true);

    const result = __testExports.filterPseudoSources(stats, mapFn);
    const expected = Array.from({ length: 4 }, () => true);

    expect(result).toEqual(expected);
    expect(mapFn).toHaveBeenCalledTimes(4);
  });

  it("should filter based on mapFn", () => {
    const stats: StatCalculated[] = [
      { sources: [{ valid: true }], type: ModifierType.Explicit },
      { sources: [{ valid: false }], type: ModifierType.Explicit },
      {
        sources: [{ valid: false }, { valid: true }],
        type: ModifierType.Enchant,
      },
    ] as unknown as StatCalculated[];
    const mapFn = vi.fn();
    mapFn.mockImplementation((calc, source) => {
      if (source.valid) {
        return calc.type;
      }
    });

    const result = __testExports.filterPseudoSources(stats, mapFn);
    const expected = [ModifierType.Explicit, ModifierType.Enchant];

    expect(result).toEqual(expected);
    expect(mapFn).toHaveBeenCalledTimes(4);
  });
});

const FireResRef = "#% to Fire Resistance";
const ColdResRef = "#% to Cold Resistance";
const MovementSpeedRef = "#% increased Movement Speed";
const StrengthRef = "# to Strength";
const DexterityRef = "# to Dexterity";
const IntelligenceRef = "# to Intelligence";
const StrIntRef = "# to Strength and Intelligence";
const AllAttrRef = "# to all Attributes";
const MaxLifeRef = "# to maximum Life";
const BreachTabletRef = "Adds an Otherworldy Breach to a Map \n# use remaining";
const FireAttackRef = "Adds # to # Fire damage to Attacks";
const ColdAttackRef = "Adds # to # Cold damage to Attacks";
const LightningAttackRef = "Adds # to # Lightning damage to Attacks";

function createStatHelper(
  ref: string,
  value: number = 25,
  type: ModifierType = ModifierType.Explicit,
  bounds?: { min: number; max: number },
): StatCalculated {
  const min = bounds?.min ?? value;
  const max = bounds?.max ?? value;
  const stat: Stat = {
    ref,
    matchers: [{ string: ref }],
    better: StatBetter.PositiveRoll,
    trade: {
      inverted: undefined,
      option: undefined,
      ids: { [type]: [`${type}.${ref}`] },
    },
  };

  return {
    stat,
    type,
    sources: [
      {
        contributes: {
          value,
          min,
          max,
        },
        modifier: {
          info: {
            type,
            tags: [],
          },
          stats: [],
        },
        stat: {
          stat,
          translation: {
            string: ref,
          },
          roll: {
            unscalable: false,
            dp: false,
            value,
            min,
            max,
          },
        },
      },
    ],
  };
}

describe("filterPseudo", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    setupTests();
    await init("en");
  });

  it("should do nothing if no stats by type", () => {
    const ctx: FiltersCreationContext = {
      item: {} as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType).toHaveLength(0);
  });

  it("should add pseudo for stat", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [createStatHelper(FireResRef)],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(2);
    const totalRes = ctx.filters.find(
      (f) => f.statRef === "#% total Elemental Resistance",
    );
    const fireRes = ctx.filters.find(
      (f) => f.statRef === "#% total to Fire Resistance",
    );

    expect(totalRes).toBeDefined();
    expect(fireRes).toBeDefined();
    expect(totalRes?.disabled).toBe(false);
    expect(fireRes?.disabled).toBe(true);
    expect(totalRes?.roll?.value).toBe(25);
    expect(fireRes?.roll?.value).toBe(25);
  });

  it("should add 2 different pseudos", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [
        createStatHelper(FireResRef),
        createStatHelper(MovementSpeedRef),
      ],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(3);
    const totalRes = ctx.filters.find(
      (f) => f.statRef === "#% total Elemental Resistance",
    );
    const fireRes = ctx.filters.find(
      (f) => f.statRef === "#% total to Fire Resistance",
    );
    const movementSpeed = ctx.filters.find(
      (f) => f.statRef === MovementSpeedRef,
    );

    expect(totalRes).toBeDefined();
    expect(fireRes).toBeDefined();
    expect(movementSpeed).toBeDefined();
  });

  it("should merge two of same stats", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [createStatHelper(FireResRef), createStatHelper(FireResRef)],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(2);
    const totalRes = ctx.filters.find(
      (f) => f.statRef === "#% total Elemental Resistance",
    );
    const fireRes = ctx.filters.find(
      (f) => f.statRef === "#% total to Fire Resistance",
    );

    expect(totalRes).toBeDefined();
    expect(fireRes).toBeDefined();
    expect(totalRes?.sources).toHaveLength(2);
    expect(totalRes?.roll?.value).toBe(50);
    expect(fireRes?.sources).toHaveLength(2);
    expect(fireRes?.roll?.value).toBe(50);
  });

  it("should join related stats", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [
        createStatHelper(MaxLifeRef),
        createStatHelper(StrengthRef),
      ],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(3);
    const maxLife = ctx.filters.find(
      (f) => f.statRef === "+# total maximum Life",
    );
    const totalAttr = ctx.filters.find(
      (f) => f.statRef === "+# total to Attributes",
    );
    const str = ctx.filters.find((f) => f.statRef === "+# total to Strength");

    expect(maxLife).toBeDefined();
    expect(totalAttr).toBeDefined();
    expect(str).toBeDefined();
    expect(maxLife?.sources).toHaveLength(2);
    expect(maxLife?.roll?.value).toBe(75);
    expect(totalAttr?.disabled).toBe(false);
    expect(totalAttr?.hidden).toBeUndefined();
    expect(totalAttr?.roll?.value).toBe(25);
    expect(str?.sources).toHaveLength(1);
    expect(str?.roll?.value).toBe(25);
    expect(str?.disabled).toBe(true);
    expect(str?.hidden).toBe("filters.hide_attr");
  });

  it("should only keep highest ele res", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [
        createStatHelper(FireResRef),
        createStatHelper(ColdResRef, 50),
      ],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(2);
    const totalRes = ctx.filters.find(
      (f) => f.statRef === "#% total Elemental Resistance",
    );
    const coldRes = ctx.filters.find(
      (f) => f.statRef === "#% total to Cold Resistance",
    );

    expect(totalRes).toBeDefined();
    expect(coldRes).toBeDefined();
    expect(totalRes?.disabled).toBe(false);
    expect(coldRes?.disabled).toBe(true);
    expect(totalRes?.roll?.value).toBe(75);
    expect(coldRes?.roll?.value).toBe(50);
  });

  it("should add tablet implicits", () => {
    const ctx: FiltersCreationContext = {
      item: { info: { refName: "name" } } as ParsedItem,
      searchInRange: 0,
      filters: [],
      statsByType: [
        createStatHelper(BreachTabletRef, 8, ModifierType.Implicit),
      ],
    };

    filterPseudo(ctx);

    expect(ctx.statsByType.length).toBe(0);
    expect(ctx.filters.length).toBe(1);
    const uses = ctx.filters.find((f) => f.statRef === "# uses remaining");

    expect(uses).toBeDefined();
    expect(uses?.disabled).toBe(false);
    expect(uses?.roll?.value).toBe(8);
  });

  describe("total to Attributes pseudo", () => {
    it("sums single and dual attributes with proper multipliers and hides individual attributes", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Ring" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [
          createStatHelper(StrengthRef, 20),
          createStatHelper(StrIntRef, 15),
        ],
      };

      filterPseudo(ctx);

      expect(ctx.statsByType).toHaveLength(0);
      const totalAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to Attributes",
      );
      const str = ctx.filters.find((f) => f.statRef === "+# total to Strength");
      const int = ctx.filters.find(
        (f) => f.statRef === "+# total to Intelligence",
      );

      expect(totalAttr).toBeDefined();
      expect(totalAttr?.tradeId).toEqual(["pseudo.pseudo_total_attributes"]);
      expect(totalAttr?.disabled).toBe(false);
      expect(totalAttr?.hidden).toBeUndefined();
      expect(totalAttr?.roll?.value).toBe(50);

      expect(str?.roll?.value).toBe(35);
      expect(str?.disabled).toBe(true);
      expect(str?.hidden).toBe("filters.hide_attr");

      expect(int?.roll?.value).toBe(15);
      expect(int?.disabled).toBe(true);
      expect(int?.hidden).toBe("filters.hide_attr");
    });

    it("multiplies all Attributes by 3 and drops redundant equal single-attribute pseudos", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Amulet" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [createStatHelper(AllAttrRef, 12)],
      };

      filterPseudo(ctx);

      const totalAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to Attributes",
      );
      const allAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to all Attributes",
      );

      expect(totalAttr?.roll?.value).toBe(36);
      expect(totalAttr?.disabled).toBe(false);
      expect(totalAttr?.hidden).toBeUndefined();

      expect(allAttr?.roll?.value).toBe(12);
      expect(allAttr?.disabled).toBe(true);
      expect(allAttr?.hidden).toBe("filters.hide_total_all_attr");

      expect(
        ctx.filters.find((f) => f.statRef === "+# total to Strength"),
      ).toBeUndefined();
      expect(
        ctx.filters.find((f) => f.statRef === "+# total to Dexterity"),
      ).toBeUndefined();
      expect(
        ctx.filters.find((f) => f.statRef === "+# total to Intelligence"),
      ).toBeUndefined();
    });

    it("keeps individual and all-attributes hidden when both all Attributes and a single attribute exist", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Amulet" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [
          createStatHelper(AllAttrRef, 10),
          createStatHelper(DexterityRef, 25),
        ],
      };

      filterPseudo(ctx);

      const totalAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to Attributes",
      );
      const allAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to all Attributes",
      );
      const dex = ctx.filters.find(
        (f) => f.statRef === "+# total to Dexterity",
      );
      const str = ctx.filters.find((f) => f.statRef === "+# total to Strength");
      const int = ctx.filters.find(
        (f) => f.statRef === "+# total to Intelligence",
      );

      expect(totalAttr?.roll?.value).toBe(55);
      expect(totalAttr?.disabled).toBe(false);
      expect(totalAttr?.hidden).toBeUndefined();

      expect(allAttr?.roll?.value).toBe(10);
      expect(allAttr?.disabled).toBe(true);
      expect(allAttr?.hidden).toBe("filters.hide_total_all_attr");

      expect(dex?.roll?.value).toBe(35);
      expect(dex?.hidden).toBe("filters.hide_attr");
      expect(str?.roll?.value).toBe(10);
      expect(str?.hidden).toBe("filters.hide_attr");
      expect(int?.roll?.value).toBe(10);
      expect(int?.hidden).toBe("filters.hide_attr");
    });

    it("does not enable hidden constant attribute pseudo on uniques", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Unique Ring" },
          rarity: ItemRarity.Unique,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [
          createStatHelper(StrengthRef, 20, ModifierType.Explicit, {
            min: 20,
            max: 20,
          }),
        ],
      };

      filterPseudo(ctx);

      const totalAttr = ctx.filters.find(
        (f) => f.statRef === "+# total to Attributes",
      );
      expect(totalAttr?.hidden).toBe("filters.hide_const_roll");
      expect(totalAttr?.disabled).toBe(true);
    });
  });

  describe("flat elemental damage to attacks pseudo", () => {
    it("creates a checked pseudo and keeps the individual stat visible and unchecked right below it", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Ruby Ring" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 10,
        filters: [],
        statsByType: [
          createStatHelper(FireResRef, 30),
          createStatHelper(FireAttackRef, 22, ModifierType.Explicit, {
            min: 18,
            max: 26,
          }),
        ],
      };

      filterPseudo(ctx);

      expect(ctx.statsByType).toHaveLength(0);
      const pseudoIdx = ctx.filters.findIndex(
        (f) => f.tradeId[0] === "item.elemental_attack_damage",
      );
      expect(pseudoIdx).toBeGreaterThan(-1);

      const pseudoFilter = ctx.filters[pseudoIdx];
      const fireFilter = ctx.filters[pseudoIdx + 1];

      expect(pseudoFilter.statRef).toBe(ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF);
      expect(pseudoFilter.tag).toBe(FilterTag.Pseudo);
      expect(pseudoFilter.disabled).toBe(false);
      expect(pseudoFilter.hidden).toBeUndefined();
      expect(pseudoFilter.roll?.value).toBe(22);
      expect(pseudoFilter.roll?.min).toBe(19);
      expect(pseudoFilter.sources).toHaveLength(1);

      expect(fireFilter.statRef).toBe(FireAttackRef);
      expect(fireFilter.tag).toBe(FilterTag.Explicit);
      expect(fireFilter.disabled).toBe(true);
      expect(fireFilter.hidden).toBeUndefined();
      expect(fireFilter.roll?.value).toBe(22);
    });

    it("sums multiple elemental attack mods and places individual mods sorted descending below it", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Gloves" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 10,
        filters: [],
        statsByType: [
          createStatHelper(ColdAttackRef, 17.5, ModifierType.Explicit, {
            min: 14,
            max: 21,
          }),
          createStatHelper(LightningAttackRef, 31, ModifierType.Explicit, {
            min: 25,
            max: 37,
          }),
          createStatHelper(FireAttackRef, 21.5, ModifierType.Explicit, {
            min: 18,
            max: 25,
          }),
        ],
      };

      filterPseudo(ctx);

      expect(ctx.statsByType).toHaveLength(0);
      expect(ctx.filters).toHaveLength(4);
      expect(ctx.filters[0].tradeId).toEqual(["item.elemental_attack_damage"]);
      expect(ctx.filters[0].disabled).toBe(false);
      expect(ctx.filters[0].roll?.value).toBe(70);
      expect(ctx.filters[0].roll?.min).toBe(63);
      expect(ctx.filters[0].sources).toHaveLength(3);

      expect(ctx.filters[1].statRef).toBe(LightningAttackRef);
      expect(ctx.filters[2].statRef).toBe(FireAttackRef);
      expect(ctx.filters[3].statRef).toBe(ColdAttackRef);
      expect(
        ctx.filters.slice(1).every((f) => f.disabled && f.hidden === undefined),
      ).toBe(true);
    });

    it("leaves implicit and augment elemental attack mods untouched", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Fire Quiver" },
          rarity: ItemRarity.Rare,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [
          createStatHelper(FireAttackRef, 4, ModifierType.Implicit),
          createStatHelper(FireAttackRef, 10, ModifierType.Augment),
        ],
      };

      filterPseudo(ctx);

      expect(
        ctx.filters.find(
          (f) => f.tradeId[0] === "item.elemental_attack_damage",
        ),
      ).toBeUndefined();
      expect(ctx.statsByType).toHaveLength(2);
    });

    it("skips creating the elemental attack pseudo on unique items", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Unique Gloves" },
          rarity: ItemRarity.Unique,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [
          createStatHelper(ColdAttackRef, 20, ModifierType.Explicit, {
            min: 15,
            max: 25,
          }),
        ],
      };

      filterPseudo(ctx);

      expect(
        ctx.filters.find(
          (f) => f.tradeId[0] === "item.elemental_attack_damage",
        ),
      ).toBeUndefined();
      expect(ctx.statsByType).toHaveLength(1);
    });
  });

  describe("weighted-sum item rarity pseudo", () => {
    it("combines implicit, explicit, and enchant rarity, excludes augments, and places individuals unchecked below", () => {
      const ctx: FiltersCreationContext = {
        item: {
          info: { refName: "Gold Ring" },
          rarity: ItemRarity.Rare,
          category: ItemCategory.Ring,
        } as ParsedItem,
        searchInRange: 10,
        filters: [],
        statsByType: [
          createStatHelper(ITEM_RARITY_REF, 12, ModifierType.Implicit, {
            min: 6,
            max: 15,
          }),
          createStatHelper(ITEM_RARITY_REF, 22, ModifierType.Explicit, {
            min: 18,
            max: 24,
          }),
          createStatHelper(ITEM_RARITY_REF, 8, ModifierType.Enchant, {
            min: 8,
            max: 8,
          }),
          createStatHelper(ITEM_RARITY_REF, 10, ModifierType.Augment),
          createStatHelper(ITEM_RARITY_REF, 7, ModifierType.AddedAugment),
        ],
      };

      filterPseudo(ctx);

      const pseudoIdx = ctx.filters.findIndex(
        (f) => f.tradeId[0] === "item.total_item_rarity",
      );
      expect(pseudoIdx).toBe(0);
      const pseudoFilter = ctx.filters[pseudoIdx];
      expect(pseudoFilter.statRef).toBe(ITEM_RARITY_PSEUDO_REF);
      expect(pseudoFilter.tag).toBe(FilterTag.Pseudo);
      expect(pseudoFilter.disabled).toBe(false);
      expect(pseudoFilter.hidden).toBeUndefined();
      expect(pseudoFilter.roll?.value).toBe(42);
      expect(pseudoFilter.roll?.min).toBe(37);
      expect(pseudoFilter.sources).toHaveLength(3);

      const individuals = ctx.filters.slice(pseudoIdx + 1);
      expect(individuals).toHaveLength(3);
      expect(individuals.map((f) => [f.tag, f.roll?.value, f.disabled])).toEqual([
        [FilterTag.Explicit, 22, true],
        [FilterTag.Implicit, 12, true],
        [FilterTag.Enchant, 8, true],
      ]);
      expect(individuals.every((f) => f.hidden === undefined)).toBe(true);
      expect(
        ctx.statsByType.map((s) => s.type),
      ).toEqual([ModifierType.Augment, ModifierType.AddedAugment]);
    });

    it("auto-selects weighted-sum rarity on Ring and Amulet, leaves unchecked on Helmet, Gloves, Boots, and Weapon", () => {
      for (const category of [ItemCategory.Ring, ItemCategory.Amulet]) {
        const ctx: FiltersCreationContext = {
          item: {
            info: { refName: category },
            rarity: ItemRarity.Rare,
            category,
          } as ParsedItem,
          searchInRange: 0,
          filters: [],
          statsByType: [createStatHelper(ITEM_RARITY_REF, 20)],
        };
        filterPseudo(ctx);
        const rarity = ctx.filters.find(
          (f) => f.tradeId[0] === "item.total_item_rarity",
        );
        expect(rarity?.disabled).toBe(false);
      }

      for (const category of [
        ItemCategory.Helmet,
        ItemCategory.Gloves,
        ItemCategory.Boots,
        ItemCategory.Dagger,
      ]) {
        const ctx: FiltersCreationContext = {
          item: {
            info: { refName: category },
            rarity: ItemRarity.Rare,
            category,
          } as ParsedItem,
          searchInRange: 0,
          filters: [],
          statsByType: [createStatHelper(ITEM_RARITY_REF, 20)],
        };
        filterPseudo(ctx);
        const rarity = ctx.filters.find(
          (f) => f.tradeId[0] === "item.total_item_rarity",
        );
        expect(rarity?.disabled).toBe(true);
      }
    });

    it("skips weighted-sum rarity on Unique items, Maps, and Tablets, and when total <= 0", () => {
      for (const item of [
        {
          info: { refName: "Unique Ring" },
          rarity: ItemRarity.Unique,
          category: ItemCategory.Ring,
        },
        {
          info: { refName: "Waystone" },
          rarity: ItemRarity.Rare,
          category: ItemCategory.Map,
        },
        {
          info: { refName: "Tablet" },
          rarity: ItemRarity.Rare,
          category: ItemCategory.Tablet,
        },
      ] as ParsedItem[]) {
        const ctx: FiltersCreationContext = {
          item,
          searchInRange: 0,
          filters: [],
          statsByType: [createStatHelper(ITEM_RARITY_REF, 20)],
        };
        filterPseudo(ctx);
        expect(
          ctx.filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
        ).toBeUndefined();
        expect(ctx.statsByType).toHaveLength(1);
      }

      const zeroCtx: FiltersCreationContext = {
        item: {
          info: { refName: "Gold Ring" },
          rarity: ItemRarity.Rare,
          category: ItemCategory.Ring,
        } as ParsedItem,
        searchInRange: 0,
        filters: [],
        statsByType: [createStatHelper(ITEM_RARITY_REF, -5)],
      };
      filterPseudo(zeroCtx);
      expect(
        zeroCtx.filters.find((f) => f.tradeId[0] === "item.total_item_rarity"),
      ).toBeUndefined();
      expect(zeroCtx.statsByType).toHaveLength(1);
    });
  });

  describe("weapon pseudo suppression", () => {
    it("disables resistance, chaos res, attribute, life, movement speed, and elemental attack pseudos on weapons", () => {
      for (const category of [ItemCategory.Dagger, ItemCategory.Wand]) {
        const ctx: FiltersCreationContext = {
          item: {
            info: { refName: category },
            rarity: ItemRarity.Rare,
            category,
          } as ParsedItem,
          searchInRange: 0,
          filters: [],
          statsByType: [
            createStatHelper(FireResRef, 25),
            createStatHelper("#% to Chaos Resistance", 18),
            createStatHelper(StrengthRef, 20),
            createStatHelper(MaxLifeRef, 60),
            createStatHelper(MovementSpeedRef, 10),
            createStatHelper(FireAttackRef, 15),
          ],
        };

        filterPseudo(ctx);

        expect(ctx.filters.length).toBeGreaterThan(0);
        expect(ctx.filters.every((f) => f.disabled)).toBe(true);
      }
    });

    it("keeps pseudos enabled on armours, rings, and amulets", () => {
      for (const category of [
        ItemCategory.BodyArmour,
        ItemCategory.Ring,
        ItemCategory.Amulet,
      ]) {
        const ctx: FiltersCreationContext = {
          item: {
            info: { refName: category },
            rarity: ItemRarity.Rare,
            category,
          } as ParsedItem,
          searchInRange: 0,
          filters: [],
          statsByType: [
            createStatHelper(FireResRef, 25),
            createStatHelper("#% to Chaos Resistance", 18),
            createStatHelper(StrengthRef, 20),
            createStatHelper(MaxLifeRef, 60),
            createStatHelper(MovementSpeedRef, 10),
            createStatHelper(FireAttackRef, 15),
          ],
        };

        filterPseudo(ctx);

        const enabledRefs = ctx.filters
          .filter((f) => !f.disabled)
          .map((f) => f.statRef);
        expect(enabledRefs).toContain("#% total Elemental Resistance");
        expect(enabledRefs).toContain("#% total to Chaos Resistance");
        expect(enabledRefs).toContain("+# total to Attributes");
        expect(enabledRefs).toContain("+# total maximum Life");
        expect(enabledRefs).toContain(MovementSpeedRef);
        expect(enabledRefs).toContain(ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF);
      }
    });
  });
});
