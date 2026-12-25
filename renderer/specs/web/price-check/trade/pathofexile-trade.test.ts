import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { init } from "@/assets/data";
import { parseClipboard } from "@/parser";
import { createFilters } from "@/web/price-check/filters/create-item-filters";
import {
  __testExports,
  createTradeRequest,
  DisplayItemLine,
} from "@/web/price-check/trade/pathofexile-trade";
import { createTestCreateOptions, createTestItem } from "@specs/helper";
import { setupTests } from "@specs/vitest.setup";
import { HeartOfTheWell } from "@specs/Parser/items";
import { ItemCategory, ItemRarity } from "@/parser";
import { FilterTag, StatFilter } from "@/web/price-check/filters/interfaces";
import { ModifierType, StatSource } from "@/parser/modifiers";
import {
  ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF,
  filterPseudo,
  ITEM_RARITY_PSEUDO_REF,
  ITEM_RARITY_REF,
} from "@/web/price-check/filters/pseudo";
import { resolveFirstStatRef } from "@/assets/data";

function getFetchResult(idPrefix: string) {
  const filePath = path.resolve(__dirname, "../../../docs/fetchResponses.json");
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return data.result.find((result: { id: string }) =>
    result.id.startsWith(idPrefix),
  );
}
function getTiers(lines: DisplayItemLine[] | undefined) {
  return lines?.map((line) => line.tier);
}

describe("pathofexile-trade tooltip parsing", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("preserves affix tiers for listing tooltip modifiers", () => {
    const displayItem = __testExports.parseFetchResult(
      getFetchResult("65c7c4e8"),
    );
    const tiers = getTiers(displayItem!.explicitMods);

    expect(tiers).toEqual(["P2", "S3"]);
  });

  it("reuses the same affix tier for hybrid modifier lines", () => {
    const displayItem = __testExports.parseFetchResult(
      getFetchResult("ece06af2"),
    );
    const tiers = getTiers(displayItem!.explicitMods);

    expect(tiers).toEqual(["P7", "P7", "P5", "S5", "S6"]);
  });

  it("can do many tiers to one mod", () => {
    const displayItem = __testExports.parseFetchResult(
      getFetchResult("2fa2f1ee"),
    );
    const tiers = getTiers(displayItem!.explicitMods);

    expect(tiers).toEqual(["P2 + P5", "P6", "P5", "S4", "S4", "S4"]);
  });

  it("can do many mods from one tier", () => {
    const displayItem = __testExports.parseFetchResult(
      getFetchResult("91c9f13"),
    );
    const tiers = getTiers(displayItem!.explicitMods);

    expect(tiers).toEqual(["P19", "S1", "S1", "S1"]);
  });
});

// FIXME: dont do integration here. change to creating item & passing in
describe("unrevealed mods count", () => {
  function unrevealedFilter(body: ReturnType<typeof createTradeRequest>) {
    return body.query.stats[0].filters.find(
      (f) => f.id === "pseudo.pseudo_number_of_unrevealed_mods",
    );
  }

  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("uses the count shown in the filter", () => {
    const item = parseClipboard(HeartOfTheWell.rawText)._unsafeUnwrap();
    const filters = createFilters(item, createTestCreateOptions());
    expect(filters.veiled?.value).toBe(5);
    expect(filters.veiled?.disabled).toBe(false);

    filters.veiled!.value = 2;
    const body = createTradeRequest(filters, [], item);
    expect(unrevealedFilter(body)?.value).toEqual({ min: 2 });
    expect(body.query.filters.misc_filters?.filters.veiled?.option).toBe(
      "true",
    );
  });

  it("drops the count when it is 0", () => {
    const item = parseClipboard(HeartOfTheWell.rawText)._unsafeUnwrap();
    const filters = createFilters(item, createTestCreateOptions());

    filters.veiled!.value = 0;
    const body = createTradeRequest(filters, [], item);
    expect(unrevealedFilter(body)).toBeUndefined();
    expect(body.query.filters.misc_filters?.filters.veiled?.option).toBe(
      "true",
    );
  });
});

describe("flat elemental damage to attacks trade query", () => {
  const fireId = "explicit.stat_1573130764";
  const coldId = "explicit.stat_4067062424";
  const lightningId = "explicit.stat_1754445556";

  function makeSource(ref: string, value: number): StatSource {
    const stat = resolveFirstStatRef(ref);
    return {
      contributes: { value, min: value, max: value },
      modifier: {
        info: { type: ModifierType.Explicit, tags: [] },
        stats: [],
      },
      stat: {
        stat,
        translation: stat.matchers[0],
        roll: { unscalable: false, dp: false, value, min: value, max: value },
      },
    };
  }

  function makeEleAttackFilter(
    entries: Array<{ ref: string; value: number }>,
    roll: { min?: number | ""; max?: number | "" },
    disabled = false,
  ): StatFilter {
    const total = entries.reduce((sum, e) => sum + e.value, 0);
    return {
      tradeId: ["item.elemental_attack_damage"],
      statRef: ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF,
      text: ELEMENTAL_ATTACK_DAMAGE_PSEUDO_REF,
      tag: FilterTag.Pseudo,
      sources: entries.map((e) => makeSource(e.ref, e.value)),
      roll: {
        value: total,
        min: roll.min,
        max: roll.max,
        default: { min: total, max: total },
        dp: false,
        isNegated: false,
      },
      disabled,
    };
  }

  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("emits a single count >= 1 group for 1 elemental attack mod with min and max", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat = makeEleAttackFilter(
      [{ ref: "Adds # to # Fire damage to Attacks", value: 22 }],
      { min: 20, max: 30 },
    );

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(2);
    expect(body.query.stats[0].filters).toHaveLength(0);
    expect(body.query.stats[1]).toEqual({
      type: "count",
      value: { min: 1 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 20, max: 30 } },
        { id: coldId, value: { min: 20, max: 30 } },
        { id: lightningId, value: { min: 20, max: 30 } },
      ],
    });
  });

  it("emits 2 tiered count groups for 2 lopsided elemental attack mods", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat = makeEleAttackFilter(
      [
        { ref: "Adds # to # Lightning damage to Attacks", value: 35 },
        { ref: "Adds # to # Fire damage to Attacks", value: 8 },
      ],
      { min: 39 },
    );

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(3);
    expect(body.query.stats[1]).toEqual({
      type: "count",
      value: { min: 1 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 31 } },
        { id: coldId, value: { min: 31 } },
        { id: lightningId, value: { min: 31 } },
      ],
    });
    expect(body.query.stats[2]).toEqual({
      type: "count",
      value: { min: 2 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 7 } },
        { id: coldId, value: { min: 7 } },
        { id: lightningId, value: { min: 7 } },
      ],
    });
  });

  it("collapses equal thresholds into a single count group", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Gloves,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat = makeEleAttackFilter(
      [
        { ref: "Adds # to # Fire damage to Attacks", value: 20 },
        { ref: "Adds # to # Cold damage to Attacks", value: 20 },
      ],
      { min: 36 },
    );

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(2);
    expect(body.query.stats[1]).toEqual({
      type: "count",
      value: { min: 2 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 18 } },
        { id: coldId, value: { min: 18 } },
        { id: lightningId, value: { min: 18 } },
      ],
    });
  });

  it("emits tiered count groups for 3 elemental attack mods and collapses ties", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat = makeEleAttackFilter(
      [
        { ref: "Adds # to # Fire damage to Attacks", value: 20 },
        { ref: "Adds # to # Cold damage to Attacks", value: 20 },
        { ref: "Adds # to # Lightning damage to Attacks", value: 10 },
      ],
      { min: 45 },
    );

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(3);
    expect(body.query.stats[1]).toEqual({
      type: "count",
      value: { min: 2 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 18 } },
        { id: coldId, value: { min: 18 } },
        { id: lightningId, value: { min: 18 } },
      ],
    });
    expect(body.query.stats[2]).toEqual({
      type: "count",
      value: { min: 3 },
      disabled: false,
      filters: [
        { id: fireId, value: { min: 9 } },
        { id: coldId, value: { min: 9 } },
        { id: lightningId, value: { min: 9 } },
      ],
    });
  });

  it("emits count >= N without roll minimums when min input is cleared", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat = makeEleAttackFilter(
      [
        { ref: "Adds # to # Fire damage to Attacks", value: 25 },
        { ref: "Adds # to # Cold damage to Attacks", value: 15 },
      ],
      { min: "" },
    );

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(2);
    expect(body.query.stats[1]).toEqual({
      type: "count",
      value: { min: 2 },
      disabled: false,
      filters: [
        { id: fireId, value: {} },
        { id: coldId, value: {} },
        { id: lightningId, value: {} },
      ],
    });
  });

  it("omits count groups when disabled and allows exact element search via individual filter", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const fireStat = resolveFirstStatRef("Adds # to # Fire damage to Attacks");
    const ctx = {
      item,
      searchInRange: 0,
      filters: [] as StatFilter[],
      statsByType: [
        {
          stat: fireStat,
          type: ModifierType.Explicit,
          sources: [makeSource("Adds # to # Fire damage to Attacks", 22)],
        },
      ],
    };

    filterPseudo(ctx);
    ctx.filters[0].disabled = true;
    ctx.filters[1].disabled = false;

    const body = createTradeRequest(filters, ctx.filters, item);

    expect(body.query.stats).toHaveLength(1);
    expect(body.query.stats[0].filters).toEqual([
      { id: fireId, value: { min: 22, max: undefined }, disabled: false },
    ]);
  });

  it("emits native pseudo.pseudo_total_attributes in trade queries", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const strStat = resolveFirstStatRef("# to Strength");
    const ctx = {
      item,
      searchInRange: 0,
      filters: [] as StatFilter[],
      statsByType: [
        {
          stat: strStat,
          type: ModifierType.Explicit,
          sources: [makeSource("# to Strength", 30)],
        },
      ],
    };

    filterPseudo(ctx);
    const body = createTradeRequest(filters, ctx.filters, item);

    expect(body.query.stats[0].filters).toContainEqual({
      id: "pseudo.pseudo_total_attributes",
      value: { min: 30, max: undefined },
      disabled: false,
    });
  });
});

describe("weighted-sum item rarity trade query", () => {
  const implicitRarityId = "implicit.stat_3917489142";
  const explicitRarityId = "explicit.stat_3917489142";
  const enchantRarityId = "enchant.stat_3917489142";

  function makeRaritySource(value: number, type: ModifierType): StatSource {
    const stat = resolveFirstStatRef(ITEM_RARITY_REF);
    return {
      contributes: { value, min: value, max: value },
      modifier: {
        info: { type, tags: [] },
        stats: [],
      },
      stat: {
        stat,
        translation: stat.matchers[0],
        roll: { unscalable: false, dp: false, value, min: value, max: value },
      },
    };
  }

  beforeEach(async () => {
    setupTests();
    await init("en");
  });

  it("emits a weight group across implicit, explicit, and enchant rarity with weight 1 each", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Ring,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const stat: StatFilter = {
      tradeId: ["item.total_item_rarity"],
      statRef: ITEM_RARITY_PSEUDO_REF,
      text: ITEM_RARITY_PSEUDO_REF,
      tag: FilterTag.Pseudo,
      sources: [
        makeRaritySource(12, ModifierType.Implicit),
        makeRaritySource(25, ModifierType.Explicit),
      ],
      roll: {
        value: 37,
        min: 33,
        max: 40,
        default: { min: 33, max: 40 },
        dp: false,
        isNegated: false,
      },
      disabled: false,
    };

    const body = createTradeRequest(filters, [stat], item);

    expect(body.query.stats).toHaveLength(2);
    expect(body.query.stats[0].filters).toHaveLength(0);
    expect(body.query.stats[1]).toEqual({
      type: "weight",
      value: { min: 33, max: 40 },
      disabled: false,
      filters: [
        { id: implicitRarityId, value: { weight: 1 }, disabled: false },
        { id: explicitRarityId, value: { weight: 1 }, disabled: false },
        { id: enchantRarityId, value: { weight: 1 }, disabled: false },
      ],
    });
  });

  it("omits the weight group when disabled and allows individual explicit/implicit rarity filters", () => {
    const item = {
      ...createTestItem(),
      rarity: ItemRarity.Rare,
      category: ItemCategory.Amulet,
    };
    const filters = createFilters(item, createTestCreateOptions());
    const rarityStat = resolveFirstStatRef(ITEM_RARITY_REF);
    const ctx = {
      item,
      searchInRange: 0,
      filters: [] as StatFilter[],
      statsByType: [
        {
          stat: rarityStat,
          type: ModifierType.Implicit,
          sources: [makeRaritySource(10, ModifierType.Implicit)],
        },
        {
          stat: rarityStat,
          type: ModifierType.Explicit,
          sources: [makeRaritySource(24, ModifierType.Explicit)],
        },
      ],
    };

    filterPseudo(ctx);
    ctx.filters[0].disabled = true;
    ctx.filters[1].disabled = false;

    const body = createTradeRequest(filters, ctx.filters, item);

    expect(body.query.stats).toHaveLength(1);
    expect(body.query.stats[0].filters).toEqual([
      {
        id: explicitRarityId,
        value: { min: 24, max: undefined },
        disabled: false,
      },
      {
        id: implicitRarityId,
        value: { min: 10, max: undefined },
        disabled: true,
      },
    ]);
  });
});
